import type { DataConnection, Peer, PeerOptions } from 'peerjs';

export type { DataConnection, Peer };

/**
 * 建立 PeerJS 連線端點（第一次用到才下載 PeerJS，單人模式不用載）。
 * 預設用 PeerJS 的免費公用伺服器（只負責讓兩台瀏覽器找到彼此，遊戲資料直接點對點傳）。
 * 測試時可以在網址加 ?peer=localhost:9000 改用自己架的伺服器。
 */
export async function createPeer(id?: string): Promise<Peer> {
  const { Peer } = await import('peerjs');
  const q = new URLSearchParams(location.search).get('peer');
  const opts: PeerOptions = { debug: 1 };
  if (q) {
    const [host, port] = q.split(':');
    Object.assign(opts, { host, port: Number(port) || 9000, path: '/', secure: false });
  }
  return new Promise((resolve, reject) => {
    const p = id ? new Peer(id, opts) : new Peer(opts);
    const timer = setTimeout(() => { p.destroy(); reject(new Error('timeout')); }, 15000);
    p.on('open', () => { clearTimeout(timer); resolve(p); });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

/** 把 PeerJS 的錯誤變成給玩家看的話 */
export function peerErrorText(e: unknown): string {
  const type = (e as { type?: string })?.type ?? (e as Error)?.message;
  switch (type) {
    case 'peer-unavailable': return '找不到這個房號，請確認房號，或請房主重新建立房間';
    case 'unavailable-id': return '房號撞號了，請再試一次';
    case 'network': case 'server-error': case 'socket-error': case 'socket-closed': case 'timeout':
      return '連不上配對伺服器，請檢查網路後再試一次';
    case 'browser-incompatible': return '這個瀏覽器不支援連線，請改用 Chrome、Edge 或 Firefox';
    case 'webrtc': return '連線失敗（可能是網路限制，例如公司或學校網路），請換個網路試試';
    default: return `連線失敗（${type ?? '未知錯誤'}）`;
  }
}
