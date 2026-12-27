# 骰子酒馆（手机网页联机版）

零依赖 Node.js 服务 + 原生 HTML/CSS/JS 的多人「大话骰」游戏。手机浏览器直接打开网址即可开房、发邀请链接、2~5 人实时对战；服务端权威判定骰子、回合、喊数与开盅结算，不含机器人。

## 快速启动

### 1. 准备环境

1. 将源码压缩包完整解压，进入解压后的 `dice-tavern` 文件夹。
2. 安装 Node.js 18 或更新版本，可在终端运行 `node --version` 检查。
3. 项目没有第三方 npm 依赖，**无需执行 `npm install`**。

### 2. 启动服务

最省事的方式：双击项目里的 `start-game.bat`，它会自动启动服务并打开浏览器（已启动时只打开浏览器）。

也可以在项目根目录（`package.json` 所在目录）运行：

```bash
npm start
```

也可以不经过 npm，直接运行：

```bash
node server.js
```

默认端口为 `8080`（云平台与 IDE 端口转发通常默认放行），启动时会额外尝试监听 `3000` 作为兼容地址。启动后不要关闭终端，否则游戏服务也会停止。

### 3. 打开游戏

- 本机访问：`http://localhost:8080`
- 手机与电脑连接同一 Wi-Fi 时，访问 `http://<电脑局域网IPv4>:8080`。
- Windows 可用 `ipconfig` 查看局域网 IPv4，例如 `http://192.168.1.5:8080`。
- 如果手机无法访问，请检查电脑防火墙是否允许 Node.js 或 TCP 8080 端口入站，并确认设备处于同一网络。
- 不同网络或移动流量访问时，需要部署到公网，见下方「线上地址与部署」。

### 4. 修改端口（可选）

Windows PowerShell：

```powershell
$env:PORT=9000
npm start
```

macOS / Linux：

```bash
PORT=9000 npm start
```

此时访问地址中的端口也要改为 `9000`。兼容端口可用 `$env:LEGACY_PORT=0` 关闭。

## 项目结构

```text
dice-tavern/
├── package.json          # 项目信息与启动命令
├── server.js             # HTTP 服务、房间管理、联机 API、SSE 推送
├── public/
│   ├── index.html        # 游戏页面结构
│   ├── styles.css        # 电脑与手机端样式
│   ├── app.js            # 前端交互与网络通信
│   ├── game-core.js      # 前后端共用的角色和结算规则
│   ├── assets/           # 背景、骰盅等素材
│   └── cards/            # 角色卡牌与头像素材
├── Dockerfile            # Docker 部署配置
├── render.yaml           # Render 部署配置
└── README.md             # 本说明文档
```

源码压缩包不包含 `node_modules`、旧压缩包、调试日志、Node.js 安装包、预览截图和设计过程图片；这些内容不影响运行。

## 玩法流程

1. 房主点「创建房间」，把 6 位房间码或邀请链接发给朋友。
2. 朋友打开链接、填昵称加入，选角色后点「准备」。
3. 开局前房主可在「玩法」栏选择「带角色」或「不带角色」；不带角色时全员 5 颗骰子、不分配角色也不能发动技能。
4. 房主在全员准备后点「开始游戏」。
5. 每局开始摇骰，轮到自己时调整「个数 / 点数」后点「结束本轮」把回合交给下家；也可用「技能」「斋」「开」。
6. 开盅时选择要开的玩家，填上对方喊的点数与个数，结算全场骰子：够数则开盅者输，不够则被开者输。
7. 开盅后房主点「下一局」继续，房间不会结束；带角色玩法下一局角色会从全部角色中随机重新分配，同一局内不会重复；不带角色玩法下一局仍不分配角色。

规则：不喊「斋」时 1 点当万能骰；喊「斋」或喊 1 点时只算实际点数。整手骰子能连成顺子（5 颗为 1~5 或 2~6，6 颗为 1~6）时整手按 0 个计算，结算页的各点数合计也不计入顺子；其中一张 1 可以当作任意点数使用，例如 12345 是顺子，12346 可把 1 当 5 组成 23456，11234 可把一张 1 当 5 组成 12345，依次类推。炼金术士的 6 点等同万能 1 且永不出现豹子；扫兴大王在场且全场 1 点达到「人数+1」时，结算总数减 2；整盅骰子点数完全相同算豹子：5 颗普通豹子算 6 个、全 6 算 7 个；盲目者 6 颗普通豹子算 8 个、全 6 算 9 个。6子王发动技能后骰盅固定多出两颗 6 点，与喊什么点数无关，且不参与豹子判断。酒鬼是被动角色：参与开盅结算时输家额外罚 1 杯。喊数在线下进行：所有玩家都摇完骰子后才能发动技能或开盅，开盅时再补填对方喊的点数、个数以及是否斋开。

## 功能

- 真联机：每个玩家用自己的手机进同一房间，SSE 实时推送，断线自动回退轮询并可用本地会话恢复身份。
- 服务端权威：骰子、技能、开盅结算全部在服务端计算；未摇骰、未开盅前只能看到自己的骰子，盲者开盅前连自己的骰子也看不到。
- 玩法可选：开局前房主可切换「带角色」或「不带角色」；不带角色时全员 5 颗骰子、无技能。
- 12 个角色与技能：赌徒、小丑、六子王、先知、窥子、幺鸡、魔术师、盲目者、酒鬼、炼金术士、巨婴、扫兴大王。
- 换角色频率可在开局前由房主选择：每 1 / 3 / 5 / 10 局重新随机分配一次角色，中间各局沿用上一局角色，同一局内角色不重复。
- 对局计分：开盅结算的输家计 -1 分（酒鬼再 -1），分数显示在头像下方，整间房累计。
- 2~5 人；竖屏、横屏都有独立布局，手机浏览器可直接玩。
- 房间存内存，6 小时无活动自动清理，服务重启后房间清空。

## API

- `GET /api/roles`：角色列表。
- `POST /api/rooms`：创建房间，JSON `{ name, roleId?, mode? }`（`mode` 为 `role` 或 `plain`，默认 `role`），返回 `code`、`playerId`、`token`。
- `POST /api/rooms/:code/join`：加入或重连，JSON `{ name, playerId?, token?, roleId? }`。
- `GET /api/rooms/:code?playerId=&token=`：查看房间快照（按查看者裁剪骰子）。
- `GET /api/rooms/:code/events?playerId=&token=`：SSE 实时快照。
- `POST /api/rooms/:code/ready`：准备/取消准备 `{ playerId, token, ready }`。
- `POST /api/rooms/:code/role`：在大厅选角色 `{ playerId, token, roleId }`；对局中或 `plain` 玩法会返回 409。
- `POST /api/rooms/:code/mode`：房主在大厅切换玩法 `{ playerId, token, mode }`，`mode` 为 `role` 或 `plain`。
- `POST /api/rooms/:code/start`：房主开局。
- `POST /api/rooms/:code/next-round`：房主开下一局。
- `POST /api/rooms/:code/action`：`{ playerId, token, type }`，`type` 为 `roll`、`open`（带 `claims`，每个 claim 含 `targetId`、`face`、`count`、`zhai`）、`skill`（带 `targetId`，魔术师再带 `selfDie` 指定自己换出的骰子序号）。
- `POST /api/rooms/:code/leave`：离开房间。

## 线上地址与部署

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
