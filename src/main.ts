import { Color3, Color4, DirectionalLight, Engine, HemisphericLight, Scene, Vector3 } from './render/babylon';
import './style.css';
import { MapData } from './map/MapData';
import { World } from './sim/World';
import { LocalTransport, type NetTransport } from './net/NetTransport';
import { InputManager } from './input/InputManager';
import { MapRenderer } from './render/MapRenderer';
import { TrafficLightView } from './render/TrafficLightView';
import { CourierView } from './render/CourierView';
import { CameraRig } from './render/CameraRig';
import { Hud } from './ui/Hud';
import { Minimap } from './ui/Minimap';
import { GameAudio } from './ui/Audio';
import { FixedStepper } from './core/GameLoop';

const LOCAL_ID = 'p1';

function boot() {
  const canvas = document.getElementById('game') as HTMLCanvasElement;
  const engine = new Engine(canvas, true, { stencil: false, antialias: true }, true);
  const scene = new Scene(engine);
  scene.clearColor = new Color4(0.62, 0.82, 0.96, 1);
  scene.ambientColor = new Color3(0.3, 0.3, 0.3);
  scene.fogMode = Scene.FOGMODE_LINEAR;
  scene.fogColor = new Color3(0.72, 0.86, 0.96);
  scene.fogStart = 220;
  scene.fogEnd = 650;
  scene.skipPointerMovePicking = true;

  const hemi = new HemisphericLight('sky', new Vector3(0.2, 1, 0.1), scene);
  hemi.intensity = 0.75;
  hemi.groundColor = new Color3(0.45, 0.42, 0.4);
  const sun = new DirectionalLight('sun', new Vector3(-0.5, -1, 0.35), scene);
  sun.intensity = 0.75;

  // 世界（純模擬）
  const map = new MapData();
  const world = new World(map);
  world.addCourier(LOCAL_ID, '你', '#ff7a1a', 1);
  const net: NetTransport = new LocalTransport(world, LOCAL_ID);

  // 畫面
  new MapRenderer(scene, map).build();
  const lights = new TrafficLightView(scene, map);
  lights.build();
  const views = new Map<string, CourierView>();
  const rig = new CameraRig(scene, map);
  const input = new InputManager(canvas);
  const hud = new Hud(map);
  const minimap = new Minimap(map, document.getElementById('minimap') as HTMLCanvasElement, document.getElementById('bigmap') as HTMLCanvasElement);
  const audio = new GameAudio();
  const stepper = new FixedStepper();

  const bigmapWrap = document.getElementById('bigmap-wrap')!;
  const help = document.getElementById('help')!;
  const start = document.getElementById('start')!;
  let started = false;

  input.onKey = (code) => {
    if (code === 'KeyM') bigmapWrap.classList.toggle('show');
    if (code === 'KeyC') rig.topDown = !rig.topDown;
    if (code === 'KeyV') rig.snapBehind = true;
    if (code === 'Equal' || code === 'NumpadAdd') minimap.zoom(0.8);
    if (code === 'Minus' || code === 'NumpadSubtract') minimap.zoom(1.25);
    if (code === 'Escape' || code === 'F1') help.classList.toggle('show');
    if (code === 'KeyN') audio.muted = !audio.muted;
  };
  help.addEventListener('click', () => help.classList.remove('show'));
  const mmWrap = document.getElementById('minimap-wrap')!;
  mmWrap.addEventListener('wheel', (e) => { e.preventDefault(); minimap.zoom(e.deltaY > 0 ? 1.15 : 0.87); }, { passive: false });
  document.getElementById('mm-in')!.addEventListener('click', () => { minimap.zoom(0.8); canvas.focus(); });
  document.getElementById('mm-out')!.addEventListener('click', () => { minimap.zoom(1.25); canvas.focus(); });

  const begin = () => {
    if (started) return;
    started = true;
    start.classList.add('hide');
    audio.start();
    canvas.focus();
  };
  document.getElementById('start-btn')!.addEventListener('click', begin);
  window.addEventListener('keydown', (e) => { if (e.code === 'Enter' || e.code === 'Space') begin(); });

  let lastBump = 0;
  engine.runRenderLoop(() => {
    const frameDt = engine.getDeltaTime() / 1000;
    const snap0 = net.latest();
    const me0 = snap0.couriers.find((c) => c.id === LOCAL_ID)!;

    if (started) {
      const steps = stepper.advance(frameDt);
      for (let i = 0; i < steps; i++) {
        net.sendInput(input.read(rig.yaw));
        net.tick(stepper.dt);
      }
    }

    const snap = net.latest();
    for (const c of snap.couriers) {
      let v = views.get(c.id);
      if (!v) views.set(c.id, (v = new CourierView(scene, c)));
      v.sync(c, (x, z) => map.groundHeightAt(x, z), Math.min(frameDt, 0.1));
    }
    const me = snap.couriers.find((c) => c.id === LOCAL_ID) ?? me0;
    if (me.bumped > 0.35 && snap.time - lastBump > 0.5) {
      lastBump = snap.time;
      rig.shake = 1;
      audio.bump();
    }
    rig.update(me, Math.min(frameDt, 0.1), input.consumeMouse());
    lights.update(snap.time);
    hud.update(me, snap.time, engine.getFps());
    minimap.drawMini(me, snap.couriers, snap.time);
    if (bigmapWrap.classList.contains('show')) minimap.drawBig(me, snap.couriers, snap.time);
    audio.update(me.mode === 'ride', Math.abs(me.bike.speed) / 15, me.bike.boosting, me.horn);

    scene.render();
  });

  window.addEventListener('resize', () => engine.resize());
  document.getElementById('loading')!.classList.add('hide');

  // 開發除錯用
  (window as unknown as Record<string, unknown>).__game = { world, map, rig, scene, input };
}

boot();
