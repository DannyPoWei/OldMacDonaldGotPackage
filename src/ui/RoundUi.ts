import { CONFIG } from '../config/config';
import type { MapData } from '../map/MapData';
import type { CourierState } from '../sim/Courier';
import { cargoWeight, urgentLimitSec, type Order } from '../sim/Orders';
import type { GameEvent, WorldSnapshot } from '../sim/World';
import type { Case } from '../sim/Enforcement';
import { VIOLATIONS } from '../sim/Violations';
import { ITEM_NAMES } from '../sim/Rivalry';
import { agoText } from '../render/MarkerView';
import { JAM_NAMES } from '../sim/Traffic';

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
  private scoreboard = $('scoreboard');
  private lastBoardHtml = '';
  private shownResults = false;
  ordersVisible = true;
  /** 警察看得到的通緝犯（main 每幀更新） */
  visibleWanted = new Set<string>();
  /** 鏡頭水平角（給方向箭頭用） */
  viewYaw = 0;
  onRestart: (() => void) | null = null;
  /** 一場比賽（多局）的資訊：結算畫面用 */
  match = { round: 1, rounds: 2, nextLabel: '', scores: [] as { role: string; score: number }[] };
  /** 好友房：是不是房主、各玩家到目前為止的總分 */
  room: { isHost: boolean; totals: Record<string, number> } | null = null;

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
    $('intro-rule').innerHTML = me.role === 'police'
      ? `<b>你是警察！</b>路人報案後小地圖會出現紅圈，追到被報案的送貨員，下車走到 6 公尺內按 E 開罰單｜沒有待處理案件時每秒 +2 分｜H 開關警笛`
      : `<b>你是送貨員</b>，跟另外 ${snap.couriers.filter((c) => c.role === 'courier').length - 1} 個送貨員比分數｜到光柱按住 E 取貨，送到同色光柱下車按門鈴交貨｜撿「？」箱拿道具按 Q 丟｜看到對手違規按 R 檢舉｜騎車撞對手會撞掉他的貨，對手下車時可以按 F 搶他的機車｜小心警察`;
    const cd = snap.phase === 'countdown' ? Math.ceil(CONFIG.round.countdownSec - snap.phaseTime) : 0;
    const showGo = snap.phase === 'playing' && snap.phaseTime < 1;
    this.countdown.textContent = cd > 0 ? String(cd) : showGo ? '開始！' : '';
    this.countdown.classList.toggle('show', cd > 0 || showGo);

    if (snap.phase === 'results' && !this.shownResults) this.showResults(me, snap);
    if (snap.phase !== 'results' && this.shownResults) {
      this.shownResults = false;
      this.results.classList.remove('show');
    }

    this.renderScoreboard(snap, me);
    this.orders.style.display = this.ordersVisible && snap.phase !== 'results' ? 'block' : 'none';
    if (this.ordersVisible) this.renderOrders(snap, me);
  }

  /**
   * 警察的通緝名單：一個人一行（不再一件一件列）。
   * 看得到的人標「🎯 就在附近」；看不到的顯示最近一次報案的方向和距離。
   */
  private renderPoliceBoard(snap: WorldSnapshot, me: CourierState) {
    const byWho = new Map<string, Case[]>();
    for (const k of snap.cases) byWho.set(k.offenderId, [...(byWho.get(k.offenderId) ?? []), k]);
    const mx = me.mode === 'ride' ? me.bike.x : me.x, mz = me.mode === 'ride' ? me.bike.z : me.z;
    const rows = [...byWho.entries()].map(([id, ks]) => {
      const who = snap.couriers.find((c) => c.id === id);
      const last = ks.reduce((a, b) => (b.createdAt > a.createdAt ? b : a));
      const seen = this.visibleWanted.has(id);
      const x = seen && who ? (who.mode === 'ride' ? who.bike.x : who.x) : last.x;
      const z = seen && who ? (who.mode === 'ride' ? who.bike.z : who.z) : last.z;
      const dist = Math.hypot(x - mx, z - mz);
      return { who, ks, seen, last, dist, arrow: this.arrowTo(x - mx, z - mz), fine: ks.reduce((s, k) => s + k.fine, 0) };
    }).sort((a, b) => Number(b.seen) - Number(a.seen) || a.dist - b.dist);
    let html = `<div class="o-title">通緝名單 <span class="load">${rows.length ? `${rows.length} 人` : '治安良好 +2/秒'}</span></div>`;
    if (!rows.length) html += '<div class="o-empty">目前沒有人被報案，開著警車巡邏吧！</div>';
    for (const r of rows.slice(0, 4)) {
      const prot = r.who && r.who.protectedFor > 0 ? Math.ceil(r.who.protectedFor) : 0;
      const where = prot ? `<span class="muted">🛡️ 保護中 ${prot} 秒・無法取締</span>`
        : r.seen ? `<b class="urgent">🎯 看得到</b> ${r.arrow} ${Math.round(r.dist)}m` : r.last.clueCleared ? `<small>線索已清除・等新報案</small>` : `📍 ${r.arrow} ${Math.round(r.dist)}m <small>${agoText(snap.time - r.last.createdAt)}</small>`;
      html += `<div class="order" style="border-color:${prot ? '#8a8f98' : r.seen ? '#ff2d55' : '#ff9f1a'}"><div class="o-top"><span class="o-dot" style="background:${r.who?.color ?? '#999'}"></span>` +
        `<span class="o-item">${r.who?.name ?? '?'}</span>${where}<span class="o-pts">${r.ks.length} 件</span></div></div>`;
    }
    if (rows.length > 4) html += `<div class="o-route">還有 ${rows.length - 4} 人…</div>`;
    html += '<div class="o-foot">📍 最近一次報案的位置（現場有光柱）｜下車走到 6 公尺內按 E 開單｜舊線索走進圈裡按 E 清掉</div>';
    if (html !== this.lastOrdersHtml) {
      this.orders.innerHTML = html;
      this.lastOrdersHtml = html;
    }
  }

  /** 全玩家即時分數排行（含電腦） */
  private renderScoreboard(snap: WorldSnapshot, me: CourierState) {
    const show = snap.phase === 'playing' || snap.phase === 'countdown';
    this.scoreboard.style.display = show ? 'block' : 'none';
    if (!show) return;
    const ranked = [...snap.couriers].sort((a, b) => b.score - a.score);
    const medal = ['🥇', '🥈', '🥉', '4'];
    let html = '<div class="sb-title">即時排行</div>';
    ranked.forEach((c, i) => {
      html += `<div class="sb-row${c.id === me.id ? ' me' : ''}"><span class="sb-rank">${medal[i] ?? i + 1}</span>` +
        `<span class="sb-dot" style="background:${c.color}"></span><span class="sb-name">${c.role === 'police' ? '👮' : '🛵'} ${c.name}${c.ai ? ' <small>電腦</small>' : ''}</span>` +
        `<span class="sb-score">${c.score}</span></div>`;
    });
    if (html !== this.lastBoardHtml) {
      this.scoreboard.innerHTML = html;
      this.lastBoardHtml = html;
    }
  }

  /** 以目前鏡頭方向為「上」的方向箭頭 */
  private arrowTo(dx: number, dz: number) {
    const y = this.viewYaw;
    const fwd = dx * Math.sin(y) + dz * Math.cos(y);
    const right = dx * Math.cos(y) - dz * Math.sin(y);
    const i = ((Math.round(Math.atan2(right, fwd) / (Math.PI / 4)) % 8) + 8) % 8;
    return '↑↗→↘↓↙←↖'[i];
  }

  private renderOrders(snap: WorldSnapshot, me: CourierState) {
    if (me.role === 'police') return this.renderPoliceBoard(snap, me);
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

  private showResults(me: CourierState, snap: WorldSnapshot) {
    this.shownResults = true;
    const st = me.stats;
    $('res-score').textContent = String(me.score);
    const m = this.match;
    const last = m.round >= m.rounds;
    const ranked = [...snap.couriers].sort((a, b) => b.score - a.score);
    const medal = ['🥇', '🥈', '🥉', '4.'];
    const others = '<table class="rank">' + ranked.map((c, i) =>
      `<tr class="${c.id === me.id ? 'me' : ''}"><td>${medal[i] ?? `${i + 1}.`}</td><td><span class="o-dot" style="background:${c.color}"></span>${c.role === 'police' ? '👮' : '🛵'} ${c.name}</td>` +
      `<td>${c.role === 'police' ? `罰單 ${c.stats.tickets}` : `送達 ${c.stats.delivered}`}</td><td><b>${c.score}</b> 分</td></tr>`).join('') + '</table>';
    const myRank = ranked.findIndex((c) => c.id === me.id) + 1;
    const total = m.scores.reduce((s, x) => s + x.score, 0);
    $('res-match').innerHTML = (m.rounds > 1 ? `第 ${m.round} / ${m.rounds} 局` : '試玩') + `（${me.role === 'police' ? '警察' : '送貨員'}）` +
      `　<b>第 ${myRank} 名</b>` + others +
      (last && m.rounds > 1 && !this.room ? `<br><b>總分 ${total} 分</b>（${m.scores.map((x) => `${x.role === 'police' ? '警察' : '送貨'} ${x.score}`).join(' + ')}）` : '');
    const btn = $('results-btn') as HTMLButtonElement;
    btn.disabled = false;
    btn.textContent = last ? '同角色再玩一局（Enter）' : `下一局：${m.nextLabel}（Enter）`;
    $('menu-btn').textContent = this.room ? '離開房間' : '回主選單（換角色）';
    if (this.room) {
      // 好友房：最後一局顯示總排行；只有房主能按下一局
      const tot = this.room.totals;
      if (last) {
        const rows = snap.couriers.filter((c) => tot[c.id] !== undefined).map((c) => ({ c, t: tot[c.id] })).sort((a, b) => b.t - a.t);
        $('res-match').innerHTML += '<br><b>🏆 總排行（' + m.rounds + ' 局加總）</b><table class="rank">' + rows.map((r, i) =>
          `<tr class="${r.c.id === me.id ? 'me' : ''}"><td>${['🥇', '🥈', '🥉', '4.'][i]}</td><td><span class="o-dot" style="background:${r.c.color}"></span>${r.c.name}</td><td><b>${r.t}</b> 分</td></tr>`).join('') + '</table>';
      }
      if (this.room.isHost) btn.textContent = last ? '回大廳（Enter）' : `下一局：${m.nextLabel}（Enter）`;
      else { btn.textContent = last ? '等房主回大廳…' : '等房主開下一局…'; btn.disabled = true; }
    }
    if (me.role === 'police') {
      $('res-stats').innerHTML = [
        ['開出罰單', `${st.tickets} 件`],
        ['治安良好加分', `${st.peacePoints} 分`],
        ['開單加分', `${me.score - st.peacePoints} 分`],
        ['移動距離', `${(st.distance / 1000).toFixed(2)} 公里`],
      ].reduce((h, [k, v], i, a) => (i % 2 ? h : h + `<tr><td>${k}</td><td>${v}</td>${a[i + 1] ? `<td>${a[i + 1][0]}</td><td>${a[i + 1][1]}</td>` : ''}</tr>`), '');
      $('res-title').textContent = st.tickets >= 6 ? '📒 罰單收藏家' : st.tickets === 0 ? '🍩 摸魚警察' : st.peacePoints > 400 ? '🕊️ 和平使者' : '👮 認真執勤';
      this.results.classList.add('show');
      return;
    }
    $('res-stats').innerHTML = [
      ['送達件數', `${st.delivered} 件`],
      ['準時送達', `${st.onTime} 件`],
      ['急件', `${st.urgentDelivered} 件`],
      ['超載送達', `${st.overloadedDeliveries} 件`],
      ['單件最高分', `${st.bestDelivery} 分`],
      ['最大載重', `${st.maxLoad} 單位`],
      ['移動距離', `${(st.distance / 1000).toFixed(2)} 公里`],
      ['摔車', `${st.crashes} 次`],
      ['違規／被檢舉', `${st.violations} 次 / ${st.reported} 次`],
      ['被開罰單', `${st.ticketed} 次（罰 ${st.finesPaid} 分）`],
      ['被拖吊', `${st.towed} 次`],
      ['搶機車／被搶', `${st.steals} 次 / ${st.stolenFrom} 次`],
      ['撞掉對手的貨／自己掉貨', `${st.knocks} 件 / ${st.cargoLost} 件`],
      ['檢舉對手成功', `${st.rivalReports} 次`],
      ['用掉道具', `${st.itemsUsed} 個`],
    ].reduce((h, [k, v], i, a) => (i % 2 ? h : h + `<tr><td>${k}</td><td>${v}</td>${a[i + 1] ? `<td>${a[i + 1][0]}</td><td>${a[i + 1][1]}</td>` : ''}</tr>`), '');
    $('res-title').textContent = this.title(me);
    this.results.classList.add('show');
  }

  /** 搞笑稱號 */
  private title(me: CourierState): string {
    const s = me.stats;
    if (s.steals >= 2) return '😈 偷車大盜';
    if (s.stolenFrom >= 2) return '🥲 機車是大家的';
    if (s.ticketed >= 3) return '📒 罰單收藏家';
    if (s.knocks >= 3) return '🎳 保齡球選手';
    if (s.rivalReports >= 3) return '📸 正義魔人';
    if (s.towed >= 1) return '🚚 拖吊場 VIP';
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

  handleEvents(events: GameEvent[], meId: string, snap?: WorldSnapshot) {
    const nameOf = (id: string) => snap?.couriers.find((c) => c.id === id)?.name ?? '';
    const amPolice = snap?.couriers.find((c) => c.id === meId)?.role === 'police';
    for (const e of events) {
      switch (e.type) {
        case 'witness':
          if (e.courierId === meId) this.toast(`👀 路人看到你${VIOLATIONS[e.violation].name}，拿出手機了！快跑出他的視線`, 'muted');
          break;
        case 'reported':
          if (e.courierId === meId) this.toast(`📱 你被檢舉了！（${VIOLATIONS[e.case.type].name}）${e.case.flagrant ? '被警察當場看到！' : ''}`, 'urgent');
          // 警察：只在「有新的人被通緝」時提示，同一個人再被報案不洗版
          else if (amPolice && (e.case.flagrant || (snap?.cases.filter((k) => k.offenderId === e.courierId).length ?? 0) <= 1))
            this.toast(`📞 ${nameOf(e.courierId)} 被報案：${VIOLATIONS[e.case.type].name}${e.case.flagrant ? '（現行犯，就在你眼前！）' : ''}`, 'pick');
          break;
        case 'ticketed':
          if (e.courierId === meId) this.toast(`🚔 被開罰單！<span class="big-pts">−${e.fine}</span>${e.seized ? ' 貨物被扣押' : ''}`, 'urgent');
          else if (e.policeId === meId) this.toast(`🚔 開單成功：${nameOf(e.courierId)} ${e.cases} 件 <span class="big-pts">+${e.points}</span>`, 'deliver');
          break;
        case 'towDispatched':
          if (e.courierId === meId) this.toast(`🚚 違停被檢舉，拖吊車出發了！${e.eta} 秒後到，快回去把車騎走`, 'urgent');
          break;
        case 'towed':
          if (e.courierId === meId) this.toast(`😱 機車被拖吊了！到西北角的拖吊場付 ${CONFIG.tow.fee} 分領車`, 'urgent');
          break;
        case 'towPaid':
          if (e.courierId === meId) this.toast('機車領回來了，按 F 上車', 'pick');
          break;
        case 'alertUp':
          this.toast(amPolice
            ? `⭐ 警戒等級升到 ${e.level} 級！警車更快、開單更快、報案位置更準`
            : `🚨 違規太多，警戒等級升到 ${e.level} 級！警察變強了`, amPolice ? 'deliver' : 'urgent');
          break;
        case 'hitPedestrian':
          if (e.courierId === meId) this.toast('💥 撞到路人了！（違規）', 'muted');
          break;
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
        case 'cargoKnocked':
          if (e.courierId === meId) this.toast(`💥 被${nameOf(e.byId)}撞掉了 ${e.item}！快撿回來`, 'urgent');
          else if (e.byId === meId) this.toast(`🎳 撞掉${nameOf(e.courierId)}的 ${e.item}！`, 'deliver');
          break;
        case 'bikeStolen':
          if (e.victimId === meId) this.toast(`😱 你的機車被${nameOf(e.thiefId)}搶走了！他的車留給你了（看小地圖上的 🛵）${e.dropped ? `，車上 ${e.dropped} 件貨掉在原地` : ''}`, 'urgent');
          else if (e.thiefId === meId) this.toast(`😈 搶到${nameOf(e.victimId)}的機車！${e.dropped ? `他車上 ${e.dropped} 件貨掉在原地` : ''}`, 'deliver');
          else if (!amPolice) this.toast(`${nameOf(e.thiefId)}搶走了${nameOf(e.victimId)}的機車`, 'muted');
          break;
        case 'itemGot':
          if (e.courierId === meId) this.toast(`🎁 拿到 ${ITEM_NAMES[e.item]}！按 Q 丟在身後`, 'pick');
          break;
        case 'slipped':
          if (e.courierId === meId) this.toast(`🍌 踩到${e.ownerId === meId ? '自己' : nameOf(e.ownerId)}的香蕉皮！`, 'urgent');
          else if (e.ownerId === meId) this.toast(`🍌 ${nameOf(e.courierId)}踩到你的香蕉皮了！`, 'deliver');
          break;
        case 'fakeTrap':
          if (e.courierId === meId) this.toast(`📦💥 是${nameOf(e.ownerId)}的假包裹！`, 'urgent');
          else if (e.ownerId === meId) this.toast(`📦 ${nameOf(e.courierId)}中了你的假包裹！`, 'deliver');
          break;
        case 'droppedPicked':
          if (e.courierId !== meId && e.ownerId === meId) this.toast(`😤 你掉的 ${e.item} 被${nameOf(e.courierId)}撿走了`, 'muted');
          break;
        case 'rivalReported':
          if (e.offenderId === meId) this.toast(`📸 ${nameOf(e.reporterId)}檢舉你${e.violation}！`, 'urgent');
          else if (amPolice) this.toast(`📞 ${nameOf(e.reporterId)}檢舉${nameOf(e.offenderId)}：${e.violation}`, 'pick');
          break;
        case 'vehicleHit': {
          const victim = e.a === meId ? e.b : e.b === meId ? e.a : null;
          const meNow = snap?.couriers.find((c) => c.id === meId);
          if (victim && meNow?.knock) this.toast(`💥 被${nameOf(victim)}撞飛了！`, 'urgent');
          else if (victim && snap?.couriers.find((c) => c.id === victim)?.knock) this.toast(`💥 把${nameOf(victim)}撞飛了！`, 'deliver');
          break;
        }
        case 'policeFoul':
          if (e.policeId === meId) this.toast(`🚫 撞倒守法的${nameOf(e.courierId)}！<span class="big-pts">−${e.penalty}</span>`, 'urgent');
          else if (e.courierId === meId) this.toast(`🚓 警察撞倒守法的你，被扣 ${e.penalty} 分`, 'muted');
          break;
        case 'bikeKnocked':
          if (e.courierId === meId) this.toast('🚓💥 你停著的機車被警車撞倒了！', 'urgent');
          else if (e.policeId === meId) this.toast(`💥 撞倒${nameOf(e.courierId)}停著的機車`, 'muted');
          break;
        case 'npcKnocked':
          if (e.byId === meId) this.toast('🚓💥 把路上的機車撞倒了', 'muted');
          break;
        case 'jamStart':
          this.toast(`${JAM_NAMES[e.jam.kind]}！${e.jam.place}附近塞車 ${Math.round(e.jam.endsAt - e.jam.startedAt)} 秒（小地圖紅色路段）`, amPolice ? 'muted' : 'pick');
          break;
        case 'trafficHit':
          if (e.courierId === meId && e.crashed) this.toast(snap?.couriers.find((c) => c.id === meId)?.mode === 'ride' || snap?.couriers.find((c) => c.id === meId)?.mode === 'crashed' ? `💥 撞上路上的${e.kind === 'car' ? '汽車' : '機車'}，摔車了！` : `💥 被路上的${e.kind === 'car' ? '汽車' : '機車'}撞飛了！`, 'urgent');
          break;
        case 'rushHour':
          this.toast('🔥 尖峰時段！最後 60 秒送達分數 ×1.5，塞車路段變多', 'urgent');
          break;
      }
    }
  }
}
