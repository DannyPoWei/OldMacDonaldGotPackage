import { Color3, Color4, DirectionalLight, Engine, HemisphericLight, Scene, Vector3 } from './render/babylon';
import './style.css';
import { MapData } from './map/MapData';
import { World, type Phase } from './sim/World';
import { LocalTransport, type NetTransport } from './net/NetTransport';
import { PeerHostTransport } from './net/PeerHost';
import { PeerClientTransport } from './net/PeerClient';
import { peerErrorText } from './net/peer';
import { InputManager } from './input/InputManager';
import { MapRenderer } from './render/MapRenderer';
import { TrafficLightView } from './render/TrafficLightView';
import { Character, CourierView } from './render/CourierView';
import { hex } from './render/MeshBatcher';
import { CameraRig } from './render/CameraRig';
import { MarkerView, caseMarkers, markersFor, visibleWanted, wantedMarkers } from './render/MarkerView';
import { PedestrianView } from './render/PedestrianView';
import { TowTruckView } from './render/TowTruckView';
import { ItemView } from './render/ItemView';
import { TrafficView } from './render/TrafficView';
import type { Difficulty, PlayerRole } from './sim/types';
import { Hud } from './ui/Hud';
import { Minimap } from './ui/Minimap';
import { RoundUi } from './ui/RoundUi';
import { GameAudio } from './ui/Audio';
import { FxLayer } from './ui/Fx';
import { VIOLATIONS } from './sim/Violations';
import { FixedStepper } from './core/GameLoop';
import { angleDiff, lerp } from './core/math';
import type { CourierState } from './sim/Courier';
import { CONFIG } from './config/config';

const LOCAL_ID = 'p1';

interface Pose { x: number; z: number; y: number; heading: number; bx: number; bz: number; bh: number }
const capturePose = (c: CourierState): Pose => ({ x: c.x, z: c.z, y: c.y, heading: c.heading, bx: c.bike.x, bz: c.bike.z, bh: c.bike.heading });
const lerpAngle = (a: number, b: number, t: number) => a + angleDiff(a, b) * t;
function interpolate(c: CourierState, p: Pose | undefined, t: number): CourierState {
  if (!p || t >= 1) return c;
  // 瞬間移動（例如新的一局）不內插
  if (Math.hypot(c.x - p.x, c.z - p.z) > 5) return c;
  return {
    ...c,
    x: lerp(p.x, c.x, t), z: lerp(p.z, c.z, t), y: lerp(p.y, c.y, t), heading: lerpAngle(p.heading, c.heading, t),
    bike: { ...c.bike, x: lerp(p.bx, c.bike.x, t), z: lerp(p.bz, c.bike.z, t), heading: lerpAngle(p.bh, c.bike.heading, t) },
  };
}
const prevPose = new Map<string, Pose>();

function boot() {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const engine = new Engine(canvas, true, { stencil: false, antialias: true }, true);
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.62, 0.82, 0.96, 1);
  scene.ambientColor = new Color3(0.3, 0.3, 0.3);
  scene.fogMode = Scene.FOGMODE_LINEAR;
  scene.fogColor = new Color3(0.72, 0.86, 0.96);
  scene.fogStart = 260;
  scene.fogEnd = 900;
  scene.skipPointerMovePicking = true;

  const hemi = new HemisphericLight('sky', new Vector3(0.2, 1, 0.1), scene);
  hemi.intensity = 0.75;
  hemi.groundColor = new Color3(0.45, 0.42, 0.4);
  const sun = new DirectionalLight('sun', new Vector3(-0.5, -1, 0.35), scene);
  sun.intensity = 0.75;

  // 世界（純模擬）
  const map = new MapData();
  const world = new World(map, Date.now() & 0xffff);
  world.addCourier(LOCAL_ID, '你', '#ff7a1a', 1);
  let net: NetTransport = new LocalTransport(world, LOCAL_ID);

  // 畫面
  new MapRenderer(scene, map).build();
  const lights = new TrafficLightView(scene, map);
  lights.build();
  const markers = new MarkerView(scene, map);
  markers.buildStatic();
  const views = new Map<string, CourierView>();
  const pedView = new PedestrianView(scene);
  const towView = new TowTruckView(scene);
  const itemView = new ItemView(scene);
  const trafficView = new TrafficView(scene);
  const sirenFx = document.getElementById('siren-fx')!;
  const keysEl = document.getElementById('keys')!;
  const KEYS_COURIER = '<b>WASD</b> 移動　<b>Shift</b> 衝刺　<b>E</b> 取貨／交貨（按住）　<b>F</b> 上下車／搶車　<b>Q</b> 道具　<b>R</b> 檢舉對手　<b>H</b> 喇叭　<b>右鍵拖曳</b> 轉視角　<b>V</b> 轉到後方　<b>滾輪</b> 遠近　<b>+ / −</b> 小地圖　<b>Tab</b> 訂單板　<b>M</b> 全地圖　<b>Esc</b> 說明';
  const KEYS_POLICE = '<b>WASD</b> 開車／走路　<b>H</b> 開關警笛　<b>E</b> 開罰單（下車後）　<b>F</b> 上下車　<b>右鍵拖曳</b> 轉視角　<b>V</b> 轉到後方　<b>滾輪</b> 遠近　<b>+ / −</b> 小地圖　<b>Tab</b> 報案清單　<b>M</b> 全地圖　<b>Esc</b> 說明';
  // 出來收貨的人（警衛或收件人）
  const recipient = new Character(scene, 'recipient', hex('#5b7bd5'), 'civilian');
  recipient.root.setEnabled(false);
  let recipientPhase = 0;
  const rig = new CameraRig(scene, map);
  const input = new InputManager(canvas);
  const hud = new Hud(map);
  const roundUi = new RoundUi(map);
  const minimap = new Minimap(map, document.getElementById('minimap') as HTMLCanvasElement, document.getElementById('bigmap') as HTMLCanvasElement);
  const audio = new GameAudio();
  const stepper = new FixedStepper();

  for (const el of document.querySelectorAll('.app-version')) el.textContent = `v${__APP_VERSION__}`;

  const bigmapWrap = document.getElementById('bigmap-wrap')!;
  const help = document.getElementById('help')!;
  const fx = new FxLayer();
  // 音量與授權
  const settingsEl = document.getElementById('settings')!;
  const volKeys = ['master', 'music', 'sfx'] as const;
  const syncVol = () => {
    for (const k of volKeys) {
      const v = Math.round(audio.settings[k] * 100);
      (document.getElementById(`vol-${k}`) as HTMLInputElement).value = String(v);
      document.getElementById(`vol-${k}-v`)!.textContent = String(v);
    }
  };
  for (const k of volKeys) {
    document.getElementById(`vol-${k}`)!.addEventListener('input', (e) => {
      audio.setSettings({ [k]: Number((e.target as HTMLInputElement).value) / 100 });
      syncVol();
      if (k === 'sfx') audio.click();
    });
  }
  const openSettings = () => { syncVol(); settingsEl.classList.add('show'); };
  document.getElementById('settings-btn')!.addEventListener('click', openSettings);
  document.getElementById('start-settings')!.addEventListener('click', () => { audio.start(); openSettings(); });
  document.getElementById('settings-close')!.addEventListener('click', () => { settingsEl.classList.remove('show'); canvas.focus(); });
  settingsEl.addEventListener('click', (e) => { if (e.target === settingsEl) { settingsEl.classList.remove('show'); canvas.focus(); } });
  const start = document.getElementById('start')!;
  let started = false;

  // 單人模式一場 2 局：一局送貨、一局當警察
  let roles: PlayerRole[] = ['courier', 'police'];
  let roundIdx = 0;
  let difficulty: Difficulty = 'medium';
  let host: PeerHostTransport | null = null;
  let client: PeerClientTransport | null = null;
  const diffBtns = [...document.querySelectorAll<HTMLButtonElement>('.diff-btn')];
  const setDifficulty = (d: Difficulty) => {
    difficulty = d;
    for (const b of diffBtns) b.classList.toggle('on', b.dataset.diff === d);
    host?.setDifficulty(d);
  };
  for (const b of diffBtns) b.addEventListener('click', () => { if (!client) setDifficulty(b.dataset.diff as Difficulty); });
  const roleLabel = (r: PlayerRole) => (r === 'police' ? '換你當警察' : '換你送貨');
  const startRoundAt = (i: number) => {
    roundIdx = i;
    roundUi.match.round = i + 1;
    roundUi.match.rounds = roles.length;
    roundUi.match.nextLabel = i + 1 < roles.length ? roleLabel(roles[i + 1]) : '';
    if (i === 0) roundUi.match.scores = [];
    net.startRound(roles[i], difficulty);
    rig.snapBehind = true;
    canvas.focus();
  };
  const restart = () => {
    if (client) return; // 朋友：等房主
    if (host) {
      if (!host.nextRound()) showLobby();
      else { rig.snapBehind = true; canvas.focus(); }
      return;
    }
    if (roundIdx + 1 < roles.length) startRoundAt(roundIdx + 1);
    else startRoundAt(0);
  };
  roundUi.onRestart = restart;

  input.onKey = (code) => {
    if (code === 'KeyM') bigmapWrap.classList.toggle('show');
    if (code === 'KeyC') rig.topDown = !rig.topDown;
    if (code === 'KeyV') rig.snapBehind = true;
    if (code === 'Tab') roundUi.ordersVisible = !roundUi.ordersVisible;
    if (code === 'Equal' || code === 'NumpadAdd') minimap.zoom(0.8);
    if (code === 'Minus' || code === 'NumpadSubtract') minimap.zoom(1.25);
    if (code === 'Escape' || code === 'F1') help.classList.toggle('show');
    if (code === 'KeyN') audio.toggleMute();
    if (code === 'Enter' && started && net.latest().phase === 'results') restart();
  };
  help.addEventListener('click', () => help.classList.remove('show'));
  const mmWrap = document.getElementById('minimap-wrap')!;
  mmWrap.addEventListener('wheel', (e) => { e.preventDefault(); minimap.zoom(e.deltaY > 0 ? 1.15 : 0.87); }, { passive: false });
  document.getElementById('mm-in')!.addEventListener('click', () => { minimap.zoom(0.8); canvas.focus(); });
  document.getElementById('mm-out')!.addEventListener('click', () => { minimap.zoom(1.25); canvas.focus(); });

  const begin = (policeFirst = false) => {
    if (started || host || client) return;
    started = true;
    start.classList.add('hide');
    audio.start();
    // 試玩階段：主選單選一個角色，只玩那個角色（正式版單人是送貨＋警察 2 局）
    roles = policeFirst ? ['police'] : ['courier'];
    startRoundAt(0);
  };
  document.getElementById('start-btn')!.addEventListener('click', () => begin());
  document.getElementById('start-police')!.addEventListener('click', () => begin(true));
  window.addEventListener('keydown', (e) => {
    if ((e.target as HTMLElement)?.tagName === 'INPUT') {
      if (e.code === 'Enter' && (e.target as HTMLElement).id === 'join-code') joinRoom();
      return;
    }
    if (lobby.classList.contains('show')) {
      // 同一下 Enter 剛把畫面切回大廳，不要馬上又開始
      if (e.code === 'Enter' && host && performance.now() - lobbyShownAt > 400) lobbyStart();
      return;
    }
    if (started || host || client) return;
    if (e.code === 'Enter' || e.code === 'Space') begin();
    if (e.code === 'KeyP') begin(true);
    if (e.code === 'Digit1') setDifficulty('medium');
    if (e.code === 'Digit2') setDifficulty('high');
  });
  // 回主選單：重新載入頁面最單純（地圖用固定種子，很快）
  document.getElementById('menu-btn')!.addEventListener('click', () => location.reload());

  // ---------------------------------------------------------------------------
  // 好友房（第 5 階段）
  // ---------------------------------------------------------------------------
  const lobby = document.getElementById('lobby')!;
  const roomMsg = document.getElementById('room-msg')!;
  const nickEl = document.getElementById('nick') as HTMLInputElement;
  const codeEl = document.getElementById('join-code') as HTMLInputElement;
  nickEl.value = localStorage.getItem('omdgp-nick') ?? '';
  const nick = () => {
    const n = nickEl.value.trim().slice(0, 8) || '玩家';
    localStorage.setItem('omdgp-nick', n);
    return n;
  };
  const setBusy = (busy: boolean, msg = '') => {
    for (const id of ['room-create', 'room-join', 'start-btn', 'start-police']) (document.getElementById(id) as HTMLButtonElement).disabled = busy;
    roomMsg.textContent = msg;
  };
  const renderLobby = () => {
    const players = host ? host.players : client ? client.players : [];
    const d = host ? host.difficulty : client ? client.difficulty : difficulty;
    for (const b of diffBtns) b.classList.toggle('on', b.dataset.diff === d);
    document.getElementById('lobby-code')!.textContent = host ? host.code : (codeEl.value || '');
    const rows = players.map((p) => `<li><span class="o-dot" style="background:${p.color}"></span>${p.name}${p.host ? ' 👑 房主' : ''}${p.id === net.localPlayerId ? '（你）' : ''}</li>`);
    for (let i = players.length; i < 4; i++) rows.push('<li class="muted">🤖 電腦（開始時自動補上）</li>');
    document.getElementById('lobby-players')!.innerHTML = rows.join('');
    const n = players.length;
    document.getElementById('lobby-rounds')!.textContent = n >= 2
      ? `${n} 個人玩 ${n} 局，每局輪一個人當警察，加總分數排名`
      : '只有你一個人時，跟單人一樣玩 2 局（送貨一局、警察一局）';
    lobby.classList.toggle('is-host', !!host);
  };
  let lobbyShownAt = 0;
  function showLobby() {
    lobbyShownAt = performance.now();
    started = false;
    lobby.classList.add('show');
    renderLobby();
  }
  const hideLobby = () => lobby.classList.remove('show');
  function lobbyStart() {
    if (!host) return;
    hideLobby();
    started = true;
    audio.start();
    host.startMatch();
    rig.snapBehind = true;
    canvas.focus();
  }
  document.getElementById('lobby-start')!.addEventListener('click', lobbyStart);
  document.getElementById('lobby-leave')!.addEventListener('click', () => location.reload());

  document.getElementById('room-create')!.addEventListener('click', async () => {
    if (host || client || started) return;
    setBusy(true, '建立房間中…');
    const h = new PeerHostTransport(world, LOCAL_ID, nick());
    try {
      await h.open();
    } catch (e) {
      setBusy(false, peerErrorText(e));
      return;
    }
    host = h;
    net = h;
    h.difficulty = difficulty;
    h.onLobby = () => { if (lobby.classList.contains('show')) renderLobby(); };
    h.onLeft = (name) => roundUi.toast(`📴 ${name} 斷線了，由電腦接手`, 'muted');
    start.classList.add('hide');
    showLobby();
  });
  async function joinRoom() {
    if (host || client || started) return;
    const code = codeEl.value.replace(/\D/g, '');
    if (code.length !== 6) { roomMsg.textContent = '請輸入 6 位數房號'; return; }
    setBusy(true, '連線中…');
    const c = new PeerClientTransport(world);
    try {
      await c.join(code, nick());
    } catch (e) {
      c.leave();
      setBusy(false, (e as Error).message);
      return;
    }
    client = c;
    net = c;
    c.onLobby = () => { if (lobby.classList.contains('show')) renderLobby(); };
    c.onGameStart = () => {
      hideLobby();
      started = true;
      audio.start();
      rig.snapBehind = true;
      canvas.focus();
    };
    c.onToLobby = () => showLobby();
    c.onHostGone = () => {
      document.getElementById('host-gone')!.classList.add('show');
    };
    start.classList.add('hide');
    showLobby();
  }
  document.getElementById('room-join')!.addEventListener('click', joinRoom);
  document.getElementById('host-gone-btn')!.addEventListener('click', () => location.reload());

  let lastBump = 0;
  let shownRole = '';
  let lastCountdown = -1;
  let phase: Phase = 'intro';
  let honkTimer = 5;
  engine.runRenderLoop(() => {
    const frameDt = engine.getDeltaTime() / 1000;

    if (started) {
      const steps = stepper.advance(frameDt);
      for (let i = 0; i < steps; i++) {
        net.sendInput(input.read(rig.yaw));
        for (const c of net.latest().couriers) prevPose.set(c.id, capturePose(c));
        net.tick(stepper.dt);
      }
    }

    const myId = net.localPlayerId;
    const snap = net.latest();
    // 畫面用的狀態：在上一步與這一步之間內插，移動才會平順（模擬每秒 60 步，螢幕可能更快）
    const alpha = started ? stepper.alpha : 1;
    const shown = snap.couriers.map((c) => interpolate(c, prevPose.get(c.id), alpha));
    const me = shown.find((c) => c.id === myId) ?? shown[0];
    if (me.role !== shownRole) {
      shownRole = me.role;
      keysEl.innerHTML = me.role === 'police' ? KEYS_POLICE : KEYS_COURIER;
    }
    // 好友房：比賽資訊給結算畫面
    const m = net.match();
    if (m) {
      roundUi.match.round = m.round;
      roundUi.match.rounds = m.rounds;
      const nextPol = m.police[m.round];
      roundUi.match.nextLabel = m.round < m.rounds ? (nextPol === myId ? '換你當警察' : `${snap.couriers.find((c) => c.id === nextPol)?.name ?? '電腦'}當警察`) : '';
      roundUi.room = { isHost: net.role === 'host', totals: m.totals };
    } else roundUi.room = null;

    // 事件 → 提示與音效
    const events = net.drainEvents();
    roundUi.handleEvents(events, myId, snap);
    const posOf = (id: string) => {
      const c = shown.find((x) => x.id === id);
      if (!c) return null;
      const r = c.mode === 'ride' || c.mode === 'crashed';
      return { x: r ? c.bike.x : c.x, y: map.groundHeightAt(c.x, c.z) + 2.4, z: r ? c.bike.z : c.z };
    };
    const floatOn = (id: string, text: string, style: Parameters<typeof fx.floatAt>[4]) => {
      const p = posOf(id);
      if (p && Math.hypot(p.x - me.x, p.z - me.z) < 90) fx.floatAt(p.x, p.y, p.z, text, style);
    };
    const pedAt = (pedId: number) => snap.pedestrians.find((q) => q.id === pedId);
    for (const e of events) {
      // ---- 漫畫文字特效 ----
      switch (e.type) {
        case 'reported':
          if (e.courierId === myId) fx.shout('你被檢舉了！', 'bad', `${VIOLATIONS[e.case.type]?.name ?? '違規'}・警察知道你在哪了`);
          break;
        case 'witness': {
          const q = e.courierId === myId ? pedAt(e.pedId) : undefined;
          if (q) fx.floatAt(q.x, 2.6, q.z, '📱 拍到了！', 'bad', 1.2);
          break;
        }
        case 'ticketed':
          if (e.courierId === myId) fx.shout('嗶嗶！開單！', 'police', `罰 ${e.fine} 分${e.seized ? '・貨被扣押' : ''}`);
          else if (e.policeId === myId) fx.shout('開單成功！', 'police', `${e.cases} 件・+${e.points} 分`);
          else floatOn(e.courierId, '嗶嗶！開單！', 'police');
          break;
        case 'delivered':
          if (e.courierId === myId) {
            fx.shout('送達！', 'good', `+${e.points} 分${e.onTime ? '・準時' : ''}${e.rush ? '・尖峰 ×1.5' : ''}`);
          }
          break;
        case 'crash':
          floatOn(e.courierId, '碰！', 'boom');
          if (e.courierId === myId) rig.kick(0.6);
          break;
        case 'hitPedestrian': {
          const q = pedAt(e.pedId);
          if (q && e.courierId === myId) fx.floatAt(q.x, 2.4, q.z, '哎唷！', 'bad');
          break;
        }
        case 'slipped': floatOn(e.courierId, '滑～', 'info'); break;
        case 'fakeTrap': floatOn(e.courierId, '轟！', 'boom'); if (e.courierId === myId) rig.kick(0.6); break;
        case 'bikeStolen':
          if (e.victimId === myId) fx.shout('我的車被搶了！', 'bad', '快去追，或騎他留下的車');
          else if (e.thiefId === myId) fx.shout('搶到車了！', 'good');
          break;
        case 'cargoKnocked': if (e.courierId === myId) floatOn(e.courierId, `掉了 ${e.item}！`, 'bad'); break;
        case 'towed': if (e.courierId === myId) fx.shout('機車被拖走了！', 'bad', '到西北角拖吊場付錢領車'); break;
        case 'rushHour': fx.shout('尖峰時段！', 'good', '最後 60 秒・分數 ×1.5'); break;
        case 'urgentSpawn': if (me.role === 'courier') fx.shout('急件！', 'bad', '分數 ×2・限時'); break;
        case 'policeFoul': if (e.policeId === myId) fx.shout('撞到守法市民！', 'bad', `−${e.penalty} 分`); break;
        case 'rivalReported':
          if (e.offenderId === myId) fx.shout('被對手檢舉了！', 'bad', e.violation);
          else if (e.reporterId === myId) floatOn(myId, '+30 檢舉成功', 'good');
          break;
        case 'vehicleHit': if ((e.a === myId || e.b === myId) && e.impact > 4) rig.kick(0.3); break;
        case 'phase':
          if (e.phase === 'playing') { fx.shout('開始！', 'good'); audio.startMusic(); }
          if (e.phase === 'countdown') audio.startMusic();
          if (e.phase === 'results') { fx.shout('時間到！', 'info'); audio.stopMusic(); fx.clear(); }
          break;
      }
      if (e.type === 'itemUsed' && e.courierId === myId) audio.item();
      if (e.type === 'pickup' && e.courierId === myId) audio.pickup();
      if (e.type === 'delivered' && e.courierId === myId) audio.deliver();
      if (e.type === 'doorbell' && e.courierId === myId) audio.doorbell();
      if (e.type === 'urgentSpawn' || e.type === 'rushHour') audio.urgent();
      if (e.type === 'urgentExpired' && e.courierId === myId) audio.fail();
      if (e.type === 'crash' && e.courierId === myId) audio.crash();
      if (e.type === 'vehicleHit' && (e.a === myId || e.b === myId)) audio.bump();
      if (e.type === 'alertUp') audio.urgent();
      if (e.type === 'reported' && e.courierId === myId) audio.reported();
      if (e.type === 'ticketed' && (e.courierId === myId || e.policeId === myId)) audio.whistle();
      if (e.type === 'policeFoul' && e.policeId === myId) audio.fail();
      if (e.type === 'towDispatched' && e.courierId === myId) audio.urgent();
      if (e.type === 'towed' && e.courierId === myId) audio.fail();
      if (e.type === 'hitPedestrian' && e.courierId === myId) audio.ouch();
      if (e.type === 'itemGot' && e.courierId === myId) audio.pickup();
      if (e.type === 'trafficHit' && e.courierId === myId) audio.bump();
      if (e.type === 'slipped' && e.courierId === myId) audio.slip();
      if (e.type === 'fakeTrap' && e.courierId === myId) audio.crash();
      if (e.type === 'cargoKnocked' && e.courierId === myId) audio.fail();
      if (e.type === 'bikeStolen' && (e.victimId === myId || e.thiefId === myId)) audio.steal();
      if (e.type === 'rivalReported' && (e.offenderId === myId || e.reporterId === myId)) audio.reported();
      if (e.type === 'phase') {
        phase = e.phase;
        // 一局結束：記下分數（結算畫面要加總）
        if (e.phase === 'results') roundUi.match.scores.push({ role: me.role, score: me.score });
      }
    }
    if (phase === 'countdown') {
      const n = Math.ceil(3 - snap.phaseTime);
      if (n !== lastCountdown && n > 0) { lastCountdown = n; audio.beep(); }
    } else if (phase === 'playing' && lastCountdown !== 0) {
      lastCountdown = 0;
      audio.beep(true);
    } else if (phase === 'intro') lastCountdown = -1;

    for (const c of shown) {
      let v = views.get(c.id);
      // 換角色（送貨員 ↔ 警察）就換外觀
      if (v && v.role !== c.role) { v.dispose(); v = undefined; }
      if (!v) views.set(c.id, (v = new CourierView(scene, c)));
      v.sync(c, (x, z) => map.groundHeightAt(x, z), Math.min(frameDt, 0.1), snap.time);
    }
    for (const [id, v] of views) {
      if (!shown.some((c) => c.id === id)) { v.dispose(); views.delete(id); }
    }
    pedView.update(snap.pedestrians, snap.time);
    towView.update(snap.tows, snap.couriers, snap.time);
    trafficView.update(snap.npcs, snap.jams, (x, z) => map.groundHeightAt(x, z));
    minimap.jams = snap.jams;
    itemView.update(snap.boxes, snap.bananas, snap.dropped, snap.time, (x, z) => map.groundHeightAt(x, z));

    // 警笛：送貨員聽得到 150 公尺內開著警笛的警車（越近越大聲，左右聲道表示方向），畫面邊緣也會有波紋
    let sirenVol = 0, sirenPan = 0;
    if (snap.phase === 'playing') {
      for (const p of shown) {
        if (p.role !== 'police' || !p.siren) continue;
        if (p === me) { sirenVol = Math.max(sirenVol, 0.35); continue; }
        const dx = p.bike.x - me.x, dz = p.bike.z - me.z;
        const d = Math.hypot(dx, dz);
        const v = Math.max(0, 1 - d / CONFIG.police.sirenHearRange);
        if (v > sirenVol) {
          sirenVol = v;
          sirenPan = Math.sin(Math.atan2(dx, dz) - rig.yaw);
        }
      }
    }
    audio.siren(sirenVol, sirenPan);
    const fxOn = me.role === 'courier' && sirenVol > 0;
    sirenFx.style.opacity = fxOn ? String(Math.min(0.9, sirenVol) * (0.6 + 0.4 * Math.sin(snap.time * 8))) : '0';
    sirenFx.classList.toggle('blue', Math.floor(snap.time * 3) % 2 === 0);
    if (me.bumped > 0.35 && snap.time - lastBump > 0.5) {
      lastBump = snap.time;
      audio.bump();
    }
    if (me.waiting) {
      const o = me.cargo.find((x) => x.id === me.waiting!.orderId);
      const p = o ? map.points[o.dropoffId] : null;
      const t = 1 - me.waiting.remaining / me.waiting.total;
      if (p && t > 0.55) {
        // 從送貨點後方走出來
        const k = Math.min(1, (t - 0.55) / 0.35);
        const dx = me.x - p.x, dz = me.z - p.z;
        const d = Math.hypot(dx, dz) || 1;
        recipient.root.setEnabled(true);
        recipient.root.position.set(p.x - (dx / d) * (2 - k * 1.2), map.groundHeightAt(p.x, p.z), p.z - (dz / d) * (2 - k * 1.2));
        recipient.root.rotation.y = Math.atan2(dx, dz);
        recipientPhase += frameDt * 6;
        recipient.poseWalk(recipientPhase, k < 1 ? 1 : 0, false);
      } else recipient.root.setEnabled(false);
    } else recipient.root.setEnabled(false);
    rig.update(me, Math.min(frameDt, 0.1), input.consumeMouse());
    lights.update(snap.time);
    const seen = snap.phase === 'playing' && me.role === 'police' ? visibleWanted(me, snap.couriers, snap.cases, snap.alertLevel, map) : [];
    roundUi.visibleWanted = new Set(seen.map((c) => c.id));
    roundUi.viewYaw = rig.yaw;
    const specs = snap.phase !== 'playing' ? [] : me.role === 'police'
      ? [...wantedMarkers(seen, snap.cases), ...caseMarkers(snap.cases.filter((k) => !roundUi.visibleWanted.has(k.offenderId)), snap.couriers, snap.time)]
      : markersFor(me, snap.urgent, map, snap.dropped);
    markers.update(specs, snap.time, rig.camera.position.x, rig.camera.position.z);
    const lui = net.ui();
    const action = snap.phase === 'playing' ? lui.action : null;
    hud.update(me, snap.time, engine.getFps(), action, snap.phase === 'playing', snap.cases, snap.tows, snap.alertLevel);
    hud.updateRival(me, snap.phase === 'playing' && me.role === 'courier' ? lui.stealable : null, snap.phase === 'playing' && lui.inJam);
    roundUi.update(snap, me);
    // 小地圖：送貨員永遠看不到警察；警察也看不到送貨員（只看報案圈）
    const onMap = shown.filter((c) => c === me);
    minimap.drawMini(me, onMap, snap.time, specs, snap.cases);
    if (bigmapWrap.classList.contains('show')) minimap.drawBig(me, onMap, snap.time, specs, snap.cases);
    audio.update(me.mode === 'ride' && snap.phase === 'playing', Math.abs(me.bike.speed) / 15, me.bike.boosting, me.horn, snap.phase === 'playing');
    // 音樂：最後一分鐘或警笛靠近時變緊張
    audio.intensity = snap.phase === 'playing' && (snap.remaining < 60 || sirenVol > 0.3) ? 1 : 0;
    // 塞車時遠方的喇叭聲
    if (snap.phase === 'playing') {
      honkTimer -= frameDt;
      if (honkTimer <= 0) {
        honkTimer = lui.inJam ? 0.6 + Math.random() * 1.6 : 6 + Math.random() * 10;
        audio.distantHonk(Math.random() * 2 - 1);
      }
    }
    // 文字特效跟著攝影機投影
    const tm = scene.getTransformMatrix().m;
    const W = canvas.clientWidth, H = canvas.clientHeight;
    fx.update((x, y, z) => {
      const w = x * tm[3] + y * tm[7] + z * tm[11] + tm[15];
      if (w <= 0.1) return null;
      const nx = (x * tm[0] + y * tm[4] + z * tm[8] + tm[12]) / w;
      const ny = (x * tm[1] + y * tm[5] + z * tm[9] + tm[13]) / w;
      if (Math.abs(nx) > 1.2 || Math.abs(ny) > 1.2) return null;
      return { x: (nx + 1) / 2 * W, y: (1 - ny) / 2 * H };
    });

    scene.render();
  });

  window.addEventListener('resize', () => engine.resize());
  document.getElementById('loading')!.classList.add('hide');

  // 開發除錯用
  (window as unknown as Record<string, unknown>).__game = { world, map, rig, scene, input };
}

boot();
