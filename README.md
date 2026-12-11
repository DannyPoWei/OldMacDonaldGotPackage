# 王老先生有快遞

3D 網頁搞笑派對遊戲：送貨員騎機車搶送貨（還會違規），警察靠路人報警抓人。
完整規格見專案的開發規格文件。

## 目前進度：第 1 階段（地圖與機車）

- 600 × 600 公尺台式小鎮，3 × 3 區（工業區、河濱、住宅區、傳統市場、王老先生倉庫、學校、夜市、廟口、公園）
- 外環道路 + 主要道路（橫縱各 2 條）+ 每區 2 條次要道路，部分是單行道
- 16 個紅綠燈路口（燈號是時間的函數，連線時不用同步）
- 人行道、斑馬線、停止線、紅線、機車停車格、機車待轉格、學校限速 30 區
- 機車：油門、煞車、倒車、轉彎、衝刺能量條、撞牆滑行
- 下車步行、上車（各 1 秒，騎車按 F 會先自動減速）
- 第三人稱攝影機、俯瞰模式、小地圖、全地圖
- 左上角「⚠」只是預告之後會被檢舉的行為（超速、騎上人行道、逆向）

## 操作

| 按鍵 | 功能 |
| --- | --- |
| WASD / 方向鍵 | 騎車：油門、煞車、轉彎；步行：移動 |
| Shift | 衝刺 |
| F | 上下機車 |
| H | 喇叭 |
| 滑鼠拖曳 / 滾輪 | 轉視角 / 拉近拉遠 |
| C | 俯瞰 |
| M | 全地圖 |
| N | 靜音 |
| Esc | 操作說明 |

手把：左類比移動、RT 衝刺、LB 上下車、B 喇叭、右類比轉視角。

## 開發

```bash
npm install
npm run dev      # 本機開發伺服器
npm run build    # 型別檢查 + 打包到 dist/
```

推送後 GitHub Actions 會自動打包並發佈到 GitHub Pages（`.github/workflows/deploy.yml`）。

## 程式架構

模擬（遊戲規則）和畫面完全分開，為之後的「房主權威 P2P 連線」做準備：

```
src/
  config/gameConfig.json   所有可調數值（速度、地圖、紅綠燈秒數…）
  map/MapData.ts           地圖純資料：道路、路口、建築、障礙物、路面網格（同一個種子 → 同一張地圖）
  sim/                     遊戲模擬（不碰 3D 引擎）
    World.ts               世界狀態與固定步長更新、快照
    Courier.ts             送貨員：機車物理、步行、上下車
    TrafficLights.ts       紅綠燈（時間的純函數）
    collision.ts           圓形 vs 矩形碰撞
    types.ts               PlayerInput：玩家只送「按了什麼」
  net/NetTransport.ts      連線層介面；目前是 LocalTransport（單人），第 5 階段加 PeerJS
  input/InputManager.ts    鍵盤、手把、滑鼠 → PlayerInput
  render/                  Babylon.js 畫面（地圖合併成單一網格、紅綠燈、角色與機車、攝影機）
  ui/                      HUD、小地圖、合成音效
```

- 輸入 → `NetTransport.sendInput` → `World.step`（每秒 60 次固定步長）→ `snapshot()` → 畫面。
- 好友房時，房客只送 `PlayerInput`，房主跑 `World` 並廣播快照；畫面程式不用改。
