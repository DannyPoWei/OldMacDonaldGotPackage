import { CONFIG } from '../config/config';
import type { MapData } from '../map/MapData';
import type { CourierState } from '../sim/Courier';
import { cargoWeight, urgentLimitSec, type Order } from '../sim/Orders';
import type { GameEvent, WorldSnapshot } from '../sim/World';

const $ = (id: string) => document.getElementById(id)!;
const TIER_ICON = ['📨', '📦', '🧺', '🧊'];

function fmtTime(sec: number) {
  const s = Math.max(0, Math.ceil(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** 回合相關畫面：計時、分數、訂單板、開場、倒數、結算、跳出提示。 */
export class RoundUi {
  private timer = $('rt-timer');
  private score = $('rt-score');
  private rush = $('rt-rush');
  private orders = $('orders');
  private intro = $('intro');
  private introLine = $('intro-line');
  private countdown = $('countdown');
  private results = $('results');
  private toasts = $('toasts');
  private lastOrdersHtml = '';
  private shownResults = false;
  ordersVisible = true;
  onRestart: (() => void) | null = null;

  constructor(private map: MapData) {
    $('results-btn').addEventListener('click', () => this.onRestart?.());
  }

  private pointName(id: number) {
    const p = this.map.points[id];
    return p.hub ? p.name : `${p.name}<small>（${this.zoneName(p.zone)}）</small>`;
  }

  private zoneName(z: string) {
    return this.map.zones.find((zn) => zn.kind === z)?.name ?? '';
  }

  private dist(me: CourierState, pid: number) {
    const p = this.map.points[pid];
    return Math.round(Math.hypot(p.x - me.x, p.z - me.z));
  }

  update(snap: WorldSnapshot, me: CourierState) {
    const playing = snap.phase === 'playing';
    this.timer.textContent = fmtTime(snap.phase === 'intro' || snap.phase === 'countdown' ? CONFIG.round.playSec : snap.remaining);
    this.timer.classList.toggle('low', playing && snap.remaining <= 30);
    this.score.textContent = `${me.score}`;
    this.rush.style.display = playing && snap.remaining <= CONFIG.delivery.rushHourSec ? 'inline-block' : 'none';

    this.intro.classList.toggle('show', snap.phase === 'intro');
    this.introLine.textContent = `「${snap.introLine}」`;
    const cd = snap.phase === 'countdown' ? Math.ceil(CONFIG.round.countdownSec - snap.phaseTime) : 0;
    const showGo = snap.phase === 'playing' && snap.phaseTime < 1;
    this.countdown.textContent = cd > 0 ? String(cd) : showGo ? '開始！' : '';
    this.countdown.classList.toggle('show', cd > 0 || showGo);

    if (snap.phase === 'results' && !this.shownResults) this.showResults(me);
    if (snap.phase !== 'results' && this.shownResults) {
      this.shownResults = false;
      this.results.classList.remove('show');
    }

    this.orders.style.display = this.ordersVisible && snap.phase !== 'results' ? 'block' : 'none';
    if (this.ordersVisible) this.renderOrders(snap, me);
  }

  private renderOrders(snap: WorldSnapshot, me: CourierState) {
    const t = snap.phaseTime;
    const row = (o: Order, color: string, label: string, extra: string) =>
      `<div class="order" style="border-color:${color}"><div class="o-top"><span class="o-dot" style="background:${color}"></span>${label}` +
      `<span class="o-item">${TIER_ICON[o.tier]} ${o.item}</span><span class="o-w">${o.weight}</span>` +
      `<span class="o-pts">${o.urgent ? o.base * CONFIG.delivery.urgentMultiplier : o.base} 分</span></div>${extra}</div>`;

    const w = cargoWeight(me.cargo);
    const legal = CONFIG.cargo.bikeLegalLoad;
    const cls = w > legal ? 'over' : '';
    let html = `<div class="o-title">我的貨 <span class="load ${cls}">載重 ${w} / ${legal}${w > legal ? ' 超載！' : ''}</span></div>`;
    if (!me.cargo.length) html += '<div class="o-empty">還沒有貨，去取貨吧！</div>';
    for (const o of me.cargo) {
      const el = t - (o.pickedAt ?? t);
      const limit = o.urgent ? urgentLimitSec(o) : o.suggestedSec;
      const left = limit - el;
      const pct = Math.max(0, Math.min(1, left / limit));
      const timeTxt = o.urgent
        ? `<span class="${left < 10 ? 'warn-t' : ''}">剩 ${Math.max(0, Math.ceil(left))} 秒</span>`
        : left > 0 ? `準時獎勵 剩 ${Math.ceil(left)} 秒` : '<span class="muted">已超過建議時間</span>';
      const where = me.hand.includes(o.id) ? '<span class="tag hand">✋ 手上</span>' : '<span class="tag bike">🛵 車上</span>';
      html += row(o, o.color, `${where}${o.urgent ? '<b class="urgent">急件</b>' : ''}`,
        `<div class="o-route">送：${this.pointName(o.dropoffId)} <b>${this.dist(me, o.dropoffId)}m</b>　${timeTxt}</div>` +
        `<div class="o-bar"><div style="width:${Math.round(pct * 100)}%;background:${o.color}"></div></div>`);
    }
    html += '<div class="o-title">訂單板 <small>（到同色光柱按住 E 取貨）</small></div>';
    me.board.forEach((o) => {
      html += row(o, o.color, '',
        `<div class="o-route">取 ${this.pointName(o.pickupId)} <b>${this.dist(me, o.pickupId)}m</b> → 送 ${this.pointName(o.dropoffId)}</div>`);
    });
    if (snap.urgent) {
      const u = snap.urgent;
      html += row(u, u.color, '<b class="urgent">急件 ×2</b>',
        `<div class="o-route">取 ${this.pointName(u.pickupId)} <b>${this.dist(me, u.pickupId)}m</b> → 送 ${this.pointName(u.dropoffId)}　限時 ${Math.round(urgentLimitSec(u))} 秒</div>`);
    }
    html += '<div class="o-foot">Tab 隱藏／顯示訂單板</div>';
    if (html !== this.lastOrdersHtml) {
      this.orders.innerHTML = html;
      this.lastOrdersHtml = html;
    }
  }

  private showResults(me: CourierState) {
    this.shownResults = true;
    const st = me.stats;
    $('res-score').textContent = String(me.score);
    $('res-stats').innerHTML = [
      ['送達件數', `${st.delivered} 件`],
      ['準時送達', `${st.onTime} 件`],
      ['急件', `${st.urgentDelivered} 件`],
      ['超載送達', `${st.overloadedDeliveries} 件`],
      ['單件最高分', `${st.bestDelivery} 分`],
      ['最大載重', `${st.maxLoad} 單位`],
      ['移動距離', `${(st.distance / 1000).toFixed(2)} 公里`],
      ['摔車', `${st.crashes} 次`],
    ].map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');
    $('res-title').textContent = this.title(me);
    this.results.classList.add('show');
  }

  /** 搞笑稱號 */
  private title(me: CourierState): string {
    const s = me.stats;
    if (s.crashes >= 5) return '🤕 撞牆專家';
    if (s.delivered === 0) return '🛋️ 薪水小偷';
    if (s.overloadedDeliveries >= 3) return '🏋️ 超載之王';
    if (s.urgentDelivered >= 2) return '⚡ 急件快手';
    if (s.maxLoad >= 7) return '🧊 人體貨車';
    if (s.onTime === s.delivered && s.delivered >= 4) return '⏱️ 準時達人';
    if (s.distance > 6000) return '🛵 繞路大師';
    if (s.delivered >= 8) return '📦 送貨機器';
    return '🙂 認真打工仔';
  }

  toast(html: string, cls = '') {
    const el = document.createElement('div');
    el.className = `toast ${cls}`;
    el.innerHTML = html;
    this.toasts.appendChild(el);
    setTimeout(() => el.remove(), 2600);
  }

  handleEvents(events: GameEvent[], meId: string) {
    for (const e of events) {
      switch (e.type) {
        case 'pickup':
          if (e.courierId === meId) this.toast(`取貨：${TIER_ICON[e.order.tier]} ${e.order.item}（${e.order.weight} 單位）`, 'pick');
          break;
        case 'delivered':
          if (e.courierId === meId) {
            const tags = [e.order.urgent ? '急件 ×2' : e.onTime ? '準時' : '', e.rush ? '尖峰 ×1.5' : ''].filter(Boolean).join('・');
            this.toast(`<span class="big-pts">+${e.points}</span> ${e.order.item} 送達！${tags ? `<small>（${tags}）</small>` : ''}`, 'deliver');
          }
          break;
        case 'doorbell':
          if (e.courierId === meId) this.toast(`🔔 叮咚！等${e.who}出來收貨…`, 'pick');
          break;
        case 'deliveryCancelled':
          if (e.courierId === meId) this.toast('收件人出來沒看到人，再按一次門鈴吧', 'muted');
          break;
        case 'urgentSpawn':
          this.toast(`🚨 王老先生：急件！${e.order.item}，分數 ×2，先搶先贏！`, 'urgent');
          break;
        case 'urgentExpired':
          if (e.courierId === null) this.toast('急件沒人接，被別家搶走了…', 'muted');
          break;
        case 'rushHour':
          this.toast('🔥 尖峰時段！最後 60 秒送達分數 ×1.5', 'urgent');
          break;
      }
    }
  }
}
