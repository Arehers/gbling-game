# 骰子酒馆（手机网页联机版）

零依赖 Node.js 服务 + 原生 HTML/CSS/JS 的多人「大话骰」游戏。手机浏览器直接打开网址即可开房、发邀请链接、2~5 人实时对战；服务端权威判定骰子、回合、喊数与开盅结算，不含机器人。

## 启动

需要 Node.js 18 或更新版本。

```bash
npm start
# 或指定端口
PORT=8080 node server.js
```

- 本机：`http://localhost:3000`
- 同一 Wi-Fi 的朋友：`http://<你的局域网IP>:3000`（Windows 用 `ipconfig` 查看 IPv4，例如 `http://192.168.1.5:3000`）
- 公网：见下方「线上托管」

## 玩法流程

1. 房主点「创建房间」，把 6 位房间码或邀请链接发给朋友。
2. 朋友打开链接、填昵称加入，选角色后点「准备」。
3. 房主在全员准备后点「开始游戏」。
4. 每局开始摇骰，轮到自己时调整「个数 / 点数」后点「结束本轮」把回合交给下家；也可用「技能」「斋」「开」。
5. 开盅时选择要开的玩家，填上对方喊的点数与个数，结算全场骰子：够数则开盅者输，不够则被开者输。
6. 开盅后房主点「下一局」继续，房间不会结束；下一局角色会从全部角色中随机重新分配，同一局内不会重复。

规则：不喊「斋」时 1 点当万能骰；喊「斋」或喊 1 点时只算实际点数。整手骰子点数全不相同（5 颗或 6 颗，如 12345、123456）算顺子，整手按 0 个计算。炼金术士的 6 点等同万能 1 且永不出现豹子；扫兴大王在场且全场 1 点达到「人数+2」时，结算总数减 2；复仇者被开且输掉后给开他的人挂「仇」标记，该玩家下一局输掉多罚 1 杯。整盅骰子点数完全相同算豹子：5 颗普通豹子算 6 个、全 6 算 7 个；盲目者 6 颗普通豹子算 8 个、全 6 算 9 个。6子王发动技能后骰盅固定多出两颗 6 点，与喊什么点数无关，且不参与豹子判断。酒鬼是被动角色：参与开盅结算时输家额外罚 1 杯。喊数在线下进行：所有玩家都摇完骰子后才能发动技能或开盅，开盅时再补填对方喊的点数、个数以及是否斋开。

## 功能

- 真联机：每个玩家用自己的手机进同一房间，SSE 实时推送，断线自动回退轮询并可用本地会话恢复身份。
- 服务端权威：骰子、技能、开盅结算全部在服务端计算；未摇骰、未开盅前只能看到自己的骰子，盲者开盅前连自己的骰子也看不到。
- 14 个角色与技能：赌徒、小丑、六子王、先知、窥子、妖姬、魔术师、回音、盲目者、酒鬼、炼金术士、巨婴、扫兴大王、复仇者。
- 对局计分：开盅结算的输家计 -1 分（酒鬼、复仇标记各再 -1），分数显示在头像下方，整间房累计。
- 2~5 人；竖屏、横屏都有独立布局，手机浏览器可直接玩。
- 房间存内存，6 小时无活动自动清理，服务重启后房间清空。

## API

- `GET /api/roles`：角色列表。
- `POST /api/rooms`：创建房间，JSON `{ name, roleId? }`，返回 `code`、`playerId`、`token`。
- `POST /api/rooms/:code/join`：加入或重连，JSON `{ name, playerId?, token?, roleId? }`。
- `GET /api/rooms/:code?playerId=&token=`：查看房间快照（按查看者裁剪骰子）。
- `GET /api/rooms/:code/events?playerId=&token=`：SSE 实时快照。
- `POST /api/rooms/:code/ready`：准备/取消准备 `{ playerId, token, ready }`。
- `POST /api/rooms/:code/role`：在大厅选角色 `{ playerId, token, roleId }`；对局中会返回 409，不能中途换角色。
- `POST /api/rooms/:code/start`：房主开局。
- `POST /api/rooms/:code/next-round`：房主开下一局。
- `POST /api/rooms/:code/action`：`{ playerId, token, type }`，`type` 为 `roll`、`open`（带 `claims`，每个 claim 含 `targetId`、`face`、`count`、`zhai`）、`skill`（带 `targetId`，魔术师再带 `selfDie` 指定自己换出的骰子序号）。
- `POST /api/rooms/:code/leave`：离开房间。

## 线上地址

当前部署在 Railway：

https://gbling-game-production.up.railway.app

手机用流量或任意 Wi-Fi 都能打开。代码仓库 `Arehers/gbling-game`，推送到 `main` 后 Railway 会自动重新部署。

### Railway 部署步骤

1. 登录 railway.com → New Project → Deploy from GitHub repo → 选择 `Arehers/gbling-game`。
2. 自动识别 Node，启动命令 `npm start`，端口读取平台注入的 `PORT`。
3. 服务 Settings → Networking → Generate Domain，得到公网 HTTPS 地址。

### Render 部署（备选）

1. 把项目推到 GitHub。
2. Render 控制台 New → Web Service，选择仓库。
3. Runtime 选 Node，Build Command 留空或 `npm install`，Start Command 填 `npm start`。
4. 部署完成后用 `https://<服务名>.onrender.com` 访问。
   仓库里的 `render.yaml` 可直接用于 Blueprint 部署。

### Railway / Fly.io / 云服务器

- Railway：New Project → Deploy from GitHub，自动识别 `npm start`。
- 云服务器 + Docker：

```bash
docker build -t dice-tavern .
docker run -d -p 80:8080 -e PORT=8080 --name dice-tavern dice-tavern
```

### 注意

- Railway 免费试用额度用完后需要绑定支付方式或更换平台。
- 房间在内存中，平台重启或重新部署会清空；免费实例休眠后首个请求会慢几秒。
- 邀请链接会自动使用当前访问域名，无需改代码。
- 想长期保存战绩/房间，需要自行接数据库，目前未包含。
