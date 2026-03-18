# 多人在线德州扑克 - 技术架构文档

## 1. 架构概览
本项目基于经典的 Node.js C/S 架构，前端采用原生 Web 技术结合 Socket.io 构建实时数据台，后端通过 Express 服务提供静态页面与 REST API，并由 Socket.io 维持长链接进行扑克游戏状态流转。数据持久化层使用 SQLite 数据库。

## 2. 技术栈
- **前端 (Client)**: HTML5, CSS3, 原生 JavaScript, Socket.io-client。
- **后端 (Server)**: Node.js, Express (Web 框架)。
- **实时通信通信**: Socket.io (WebSocket)。
- **数据库**: SQLite3。
- **身份验证与安全**: JSON Web Token (JWT), Bcrypt (密码哈希), 原生 HTTPS 模块 (利用 SSL 证书开启安全层)。

## 3. 核心模块与文件结构

### 3.1 服务主入口 - `server.js`
- **生命周期与中间件**：初始化 Express 应用，监听 HTTP/HTTPS 端口，配置 JSON 解析等静态资源代理。
- **RESTful API 定义**：
  - `/api/guest-login`, `/api/login`, `/api/register`：处理用户鉴权，分发 JWT Token。
  - `/api/me`, `/api/claim-chips`：处理用户状态读取与筹码操作。
  - `/api/matchmake`, `/api/rooms`, `/api/leaderboard`：房间索引及大厅查询。
- **Socket 管理 (Real-time 事件机制)**：
  - 维护内存数据字典：`ROOMLIST`（持久房间配置表）与 `roomData`（房间实时动态表，含当前玩家、对局游戏实例、历史数据）。
  - `joinRoom` / `createRoom` / `leaveRoom(disconnect)`：管理玩家的座次逻辑、排他性重连机制及离线托管（Ghost state）处理。
  - `adminAction` / `playerAction`：转发玩家下注动作或房主系统命令至 Engine。
  - `broadcastState`：向特定房间序列化并广播当前全部实时状态结构及玩家可用暗牌信息。
  - **并发控制**：引入 `queueRoomAction` 用基于 Promise 的队列包裹房间并发动作（如大量点击下注并发处理），防范竞争条件（Race condition）。

### 3.2 游戏引擎层 - `engine.js` (PokerEngine 类)
纯粹的扑克规则与状态机封装，代码彻底解耦外部网络与数据库环境引用。
- **发牌机制 (Deck/Card)**：封装卡牌对象及标准的 Fisher-Yates 伪随机洗牌法。
- **状态流转引擎**：包含 `startNextHand`, `advTurn` (轮转), `advStage` (翻牌/转牌阶段推进), `act` (动作执行) 的核心逻辑环。具备合法验证，如：不足最高加注额处理，AI触发判定。
- **边池分配 (Pot & Showdown 分流)**：通过分析玩家的最终 `totalBet` 生成层级，构建 `pots` 数组（一个主池 + N个边池），按层级独立判定该池内的赢家。
- **牌面计算 (Hand Evaluator \`evalFull\`)**：
  - 采用降流评估器：将全部 7 张可用牌按价值降序并统计频率。
  - 支持将手牌映射为极大浮点数或整形分数（如：同花顺 > 8x10^10，四条 > 7x10^10），从而快速绝对进行手牌比较与踢脚判定。
- **Bot 策略逻辑模型**：内置了基于固定参数算法的伪AI策略：
  - **翻前策略**：利用内置手牌分度表 (Tier 1-5 判断是否对子/连牌/同花)，结合玩家风格及前位加注压力决定 Action。
  - **翻后策略**：融合自身牌力分值与公共牌面最高分值对比，进行胜率预判 (Strength)，并探测兆牌面 (Check Draw)。最终结合感知能力 (Perception) 通过 `Math.random()` 模糊化决定具体跟注/诈唬比例。

### 3.3 数据库层 - `db.js`
基于 SQLite 封装的持久层调用：
- `users` 表存储帐号核心数据（ID，用户名、加密密码、现有筹码、生涯领取救济额、总利润、是否为 Bot）。
- 接口高度业务化：如 `verifyLogin` (验证并返回无敏感结构), `updateChips` (同步芯片变动), `getTopPlayers` (按 Profit 获取排行榜并关联自身排名查寻)。

## 4. 全局数据流设计

1. **游戏更新心跳 (Game Update Flow)**：
    玩家发送 Socket 推送 (e.g. `['playerAction', {action: 'call'}]`) -> `server.js` 阻挡无权请求或并发 -> 传入 `engine.act()` -> `engine` 计算并引发 `advTurn` （状态改变）-> `engine` 触发注入回调 `broadcastStateCallback` -> `server.js` 遍历该房间构造并抹除他人手牌视角后发送 `gameUpdate` 到客户端。
2. **结算数据分离 (Showdown Data Flow)**：
    回合结束时，`engine` 计算边池及单局赢利 -> 执行 `onEndHand` 回调 -> `server.js` 向客户端独立散播只含全局暗牌揭示信息的 `showdown` 推送 -> 同时异步调用 `updateChips` 将结果写入SQLite持久层避免掉线丢失 -> 后续局次房主下指令重置或房间被解散完成垃圾回收。

## 5. 易扩展性 (Extensibility)
- **Engine 解耦性**：`PokerEngine` 完全脱离 Express 和 Socket，随时可以被抽离成独立微服务包进行分布式房间处理。
- **Bot 参数动态化**：目前基于预设规则表，如果需要更强 AI 可直接在 `getBotDecision` 中接入外部模型 API 端点进行远端调用。
