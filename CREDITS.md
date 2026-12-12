# 授權與製作（CREDITS）

## 遊戲內容
「王老先生有快遞」裡所有的 3D 模型、貼圖、招牌文字、音效和背景音樂，都是用程式即時產生的原創內容（見 `src/render/`、`src/ui/Audio.ts`），**沒有使用任何外部美術或音效素材**。
遊戲裡的商店名稱（例如便利商店「好鄰居」）都是虛構的，不代表任何真實品牌。

字型使用玩家電腦內建的字型（Noto Sans TC、微軟正黑體、蘋方等），遊戲本身不散布字型檔。

## 開源程式庫
打包進遊戲的程式庫與授權：

| 程式庫 | 版本 | 授權 |
|---|---|---|
| [Babylon.js](https://github.com/BabylonJS/Babylon.js)（@babylonjs/core） | 9.39.0 | Apache-2.0 |
| [PeerJS](https://github.com/peers/peerjs) | 1.5.5 | MIT |
| @msgpack/msgpack（PeerJS 使用） | 2.8.0 | ISC |
| eventemitter3（PeerJS 使用） | 4.0.7 | MIT |
| peerjs-js-binarypack（PeerJS 使用） | 2.1.0 | MIT |
| sdp（PeerJS 使用） | 3.2.3 | MIT |
| webrtc-adapter（PeerJS 使用） | 9.0.6 | BSD-3-Clause |

開發工具（不打包進遊戲）：Vite（MIT）、TypeScript（Apache-2.0）。

上面這些授權都允許商業使用，條件是保留版權與授權聲明：正式上架時，請把各程式庫的 LICENSE 檔一起附上（`node_modules/<套件>/LICENSE`），或在遊戲的「授權」頁列出。

## 線上服務
朋友房連線使用 PeerJS 的免費公用伺服器（0.peerjs.com）配對，實際遊戲資料是玩家之間直接傳送（WebRTC）。公用伺服器沒有服務保證，正式上線人數多時建議自架 PeerServer（MIT 授權）。
