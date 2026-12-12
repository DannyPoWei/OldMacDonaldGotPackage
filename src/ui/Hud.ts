import { CONFIG } from '../config/config';
import { Surface, type MapData } from '../map/MapData';
import type { CourierState } from '../sim/Courier';
import { lightStateAt } from '../sim/TrafficLights';
import { VIOLATIONS, type ViolationType } from '../sim/Violations';
import type { Interaction } from '../sim/World';
import type { Case, TowJob } from '../sim/Enforcement';
import { ITEM_NAMES } from '../sim/Rivalry';

const SURFACE_NAMES: Record<Surface, string> = {
  [Surface.Grass]: '草地',
  [Surface.Road]: '車道',
  [Surface.Sidewalk]: '人行道',
  [Surface.Crosswalk]: '斑馬線',
  [Surface.Plaza]: '騎樓／空地',
  [Surface.Park]: '公園',
  [Surface.Water]: '水裡？！',
  [Surface.Building]: '建築',
};

const $ = (id: string) => document.getElementById(id)!;

/** 畫面上的文字資訊（HTML 疊在 3D 畫面上）。 */
export class Hud {
  private el = {
    mode: $('hud-mode'),
    speed: $('hud-speed'),
    limit: $('hud-limit'),
    place: $('hud-place'),
    light: $('hud-light'),
    boost: $('hud-boost-fill'),
    hint: $('hint'),
    progress: $('progress'),
    progressFill: $('progress-fill'),
    warn: $('hud-warn'),
    fps: $('hud-fps'),
    boostRow: document.querySelector('#status .boost') as HTMLElement,
    item: $('hud-item'),
  };

  constructor(private map: MapData) {}

  update(c: CourierState, time: number, fps: number, action: Interaction | null, playing: boolean, cases: Case[] = [], tows: TowJob[] = [], alertLevel = 0) {
    const riding = c.mode === 'ride';
    const police = c.role === 'police';
    const modeText = police
      ? { ride: c.siren ? '🚓 警車（警笛開）' : '🚓 警車', walk: '👮 步行中', mounting: '上車中…', dismounting: '下車中…', crashed: '💥' }[c.mode]
      : { ride: '🛵 騎車中', walk: '🚶 步行中', mounting: '上車中…', dismounting: '下車中…', crashed: '💥 摔車了' }[c.mode];
    this.el.mode.textContent = modeText;
    this.el.boostRow.style.display = police ? 'none' : '';

    const speedMs = riding || c.mode === 'dismounting' ? Math.abs(c.bike.speed) : c.walkSpeed;
    const kmh = Math.round(speedMs * 3.6);
    this.el.speed.textContent = `${kmh}`;

    const limit = this.map.speedLimitAt(c.x, c.z);
    this.el.limit.textContent = limit ? `${limit}` : '—';
    const over = limit !== null && riding && kmh > limit * CONFIG.violations.speedingOverRatio;
    this.el.speed.parentElement!.classList.toggle('over', over);

    const zone = this.map.zoneAt(c.x, c.z);
    const surf = this.map.surfaceAt(c.x, c.z);
    this.el.place.textContent = `${zone ? zone.name : '外環道路'} · ${SURFACE_NAMES[surf]}`;

    // 前方路口的燈號
    this.el.light.innerHTML = this.lightAhead(c, time);

    this.el.boost.style.width = `${Math.round(c.bike.boostEnergy * 100)}%`;
    this.el.boost.classList.toggle('active', c.bike.boosting);

    // 違規預覽（第 3 階段才會真的被路人檢舉）
    const v = c.violations;
    const parts: string[] = [];
    for (const type of Object.keys(v.timers) as ViolationType[]) {
      const info = VIOLATIONS[type];
      const name = type === 'wrongWay' ? `${info.name}（${v.wrongWayDetail}）` : info.name;
      const left = info.requiredSec() - (v.timers[type] ?? 0);
      parts.push(left > 0 ? `${name} <small>${left.toFixed(1)} 秒後成立</small>` : `<b>${name}</b>`);
    }
    let warn = parts.length ? `⚠ ${parts.join('、')}` : '';
    if (police) {
      const n = cases.length;
      warn = n ? `🚨 待處理案件 <b>${n}</b> 件（不能加治安分）` : '✅ 治安良好：每秒 +2 分';
    } else {
      const mine = cases.filter((k) => k.offenderId === c.id).length;
      const tow = tows.find((j) => j.courierId === c.id);
      const extra: string[] = [];
      if (tow) extra.push(`🚚 拖吊車 <b>${Math.max(0, Math.ceil(tow.dueAt - time))}</b> 秒後到`);
      if (mine) extra.push(`📱 被檢舉 ${mine} 件`);
      if (c.protectedFor > 0) extra.push(`🛡️ 保護 ${Math.ceil(c.protectedFor)} 秒`);
      if (extra.length) warn = extra.join('　') + (warn ? `　${warn}` : '');
    }
    // 警戒等級：送貨員違規越多，警察越強（雙方都看得到）
    if (police || alertLevel > 0) {
      const max = CONFIG.alert.maxLevel;
      const stars = '★'.repeat(alertLevel) + '☆'.repeat(max - alertLevel);
      const tip = police ? (alertLevel ? '你變強了' : '違規越多你越強') : '警察變強了';
      warn = `<span class="alert-lv lv${alertLevel}">警戒 ${stars}</span> <small>${tip}</small>` + (warn ? `<br>${warn}` : '');
    }
    this.el.warn.innerHTML = warn;

    // 提示
    let hint = '';
    if (c.mode === 'walk' && police) {
      const d = Math.hypot(c.bike.x - c.x, c.bike.z - c.z);
      hint = d <= CONFIG.bike.mountRange + 1 ? '按 <b>F</b> 上警車' : `警車在 ${Math.round(d)} 公尺外`;
    } else if (c.mode === 'walk' && c.impounded) {
      hint = '🚚 機車被拖吊了，走到西北角的拖吊場付錢領車（小地圖上的光柱）';
    } else if (c.mode === 'walk') {
      const d = Math.hypot(c.bike.x - c.x, c.bike.z - c.z);
      hint = d <= CONFIG.bike.mountRange ? '按 <b>F</b> 上車' : `你的機車在 ${Math.round(d)} 公尺外（小地圖上的 🛵）`;
      const t = c.violations.timers;
      if (t.redLineParking !== undefined) hint += '　｜　🚫 機車停在紅線旁';
      else if (t.illegalParking !== undefined) hint += c.violations.parkingFit === 'outside' ? '　｜　🚫 機車壓線或停歪了（要整台停進一格）' : '　｜　🚫 機車沒停在停車格';
      else hint += '　｜　✅ 機車停在停車格';
    } else if (c.pendingDismount) {
      hint = '減速中，準備下車…（再按 F 取消）';
    }
    if (playing && action && action.kind === 'payTow') {
      hint = `🚚 拖吊場：按住 <b>E</b> 付 ${CONFIG.tow.fee} 分領回機車`;
    } else if (playing && action && action.kind === 'ticket') {
      hint = `🚨 按 <b>E</b> 開罰單：${action.target.name}（${action.cases} 件案件）`;
    } else if (playing && action && action.kind === 'ticketProtected') {
      hint = `🛡️ ${action.target.name}剛被開過單，保護中 ${Math.ceil(action.target.protectedFor)} 秒，<b>無法取締</b>`;
    } else if (playing && action && action.kind === 'clearClue') {
      hint = `🔎 這裡是${action.target.name}的舊線索，人已經不在了。按 <b>E</b> 清掉這條線索`;
    } else if (playing && action && action.kind === 'ticketNeedWalk') {
      hint = `🚨 ${action.target.name}就在旁邊！按 <b>F</b> 下車，走過去按 E 開單`;
    } else if (playing && action && action.kind === 'pickupDropped') {
      const d = action.drop;
      const dot = `<span class="cdot" style="background:${d.look.color}"></span>`;
      hint = `按住 <b>E</b> 撿起地上的貨：${dot}${d.look.item}（${d.look.weight} 單位）${d.ownerId === c.id ? '（你掉的）' : ''}`;
    } else if (playing && action && 'order' in action) {
      const o = action.order;
      const dot = `<span class="cdot" style="background:${o.color}"></span>`;
      const p = this.map.points[action.kind === 'pickup' ? o.pickupId : o.dropoffId];
      switch (action.kind) {
        case 'pickup': hint = `按住 <b>E</b> 取貨：${dot}${o.urgent ? '🚨急件 ' : ''}${o.item}（${o.weight} 單位）＠${p.name}`; break;
        case 'deliver': hint = `按住 <b>E</b> 按門鈴交貨：${dot}${o.item} → ${p.name}`; break;
        case 'takeFromBike': hint = `按住 <b>E</b> 從車上拿貨：${dot}${o.item}（送到 ${p.name}）`; break;
        case 'needDismount': hint = `${dot}${p.name}到了！停好車，按 <b>F</b> 下車把貨拿過去`; break;
      }
    }
    if (playing && c.waiting) {
      const w = c.waiting;
      hint = `🔔 已按門鈴，等${w.who}出來收貨…（別走開）`;
    }
    if (c.noticeTimer > 0) hint = `⚠ ${c.notice}`;
    this.el.hint.innerHTML = hint;
    this.el.hint.style.display = hint ? 'block' : 'none';
    this.el.hint.classList.toggle('notice', c.noticeTimer > 0);

    const busy = c.mode === 'mounting' || c.mode === 'dismounting' || c.mode === 'crashed' || c.frozen > 0;
    const interacting = c.interact.kind !== null && c.interact.progress > 0;
    const waiting = c.waiting !== null;
    this.el.progress.style.display = busy || interacting || waiting ? 'block' : 'none';
    let pct = 0;
    if (c.frozen > 0) pct = 1 - c.frozen / CONFIG.police.ticketFreezeSec;
    else if (busy) pct = c.modeProgress;
    else if (interacting) pct = c.interact.progress;
    else if (c.waiting) pct = 1 - c.waiting.remaining / c.waiting.total;
    this.el.progressFill.style.width = `${Math.round(Math.min(1, pct) * 100)}%`;
    this.el.progressFill.classList.toggle('wait', waiting);

    this.el.fps.textContent = `${Math.round(fps)} FPS`;
  }

  /** 道具、檢舉次數、搶車提示（送貨員才有） */
  updateRival(c: CourierState, stealable: CourierState | null, inJam = false) {
    const courier = c.role === 'courier';
    if (inJam) this.el.place.innerHTML += ' · <b style="color:#ff6b6b">🚗 塞車中</b>';
    if (inJam && courier && !this.el.warn.innerHTML.includes('鑽車縫')) this.el.warn.innerHTML += `${this.el.warn.innerHTML ? '<br>' : ''}<small>塞車路段騎超過 12 km/h 會算鑽車縫</small>`;
    this.el.item.style.display = courier ? '' : 'none';
    if (!courier) return;
    const item = c.item ? `<b>${ITEM_NAMES[c.item]}</b>（按 <b>Q</b> 丟）` : '<span class="muted">沒有（撿「？」箱）</span>';
    this.el.item.innerHTML = `道具：${item}　檢舉 <b>R</b> ×${c.reportsLeft}`;
    const own = Math.hypot(c.bike.x - c.x, c.bike.z - c.z);
    if (stealable && c.mode === 'walk' && own > CONFIG.bike.mountRange && c.noticeTimer <= 0) {
      this.el.hint.innerHTML = `😈 按 <b>F</b> 搶走${stealable.name}的機車（他車上的貨會掉在地上）`;
      this.el.hint.style.display = 'block';
    }
  }

  private lightAhead(c: CourierState, time: number): string {
    const fx = Math.sin(c.heading), fz = Math.cos(c.heading);
    let best: { d: number; html: string } | null = null;
    for (const it of this.map.intersections) {
      const dx = it.x - c.x, dz = it.z - c.z;
      const d = Math.hypot(dx, dz);
      if (d > 60 || d < 4) continue;
      const ahead = (dx * fx + dz * fz) / d;
      if (ahead < 0.85) continue;
      const st = lightStateAt(it, time);
      const ns = Math.abs(fz) > Math.abs(fx);
      const color = ns ? st.ns : st.ew;
      // 自己方向是紅燈時，剩餘秒數要算到對向黃燈結束
      const cyc = CONFIG.trafficLight;
      let rem = st.remaining;
      if (color === 'red' && (ns ? st.ew : st.ns) === 'green') rem += cyc.yellowSec + cyc.allRedSec;
      else if (color === 'red' && (ns ? st.ew : st.ns) === 'yellow') rem += cyc.allRedSec;
      const label = { green: '綠燈', yellow: '黃燈', red: '紅燈' }[color];
      const html = `<span class="dot ${color}"></span>${label} ${Math.ceil(rem)} 秒 <small>（前方 ${Math.round(d)} m）</small>`;
      if (!best || d < best.d) best = { d, html };
    }
    return best ? best.html : '<span class="muted">前方沒有紅綠燈</span>';
  }
}
