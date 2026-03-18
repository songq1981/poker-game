# 德州扑克机器人强化学习 (RL) 升级设计方案

## 1. 方案背景
当前 `PokerEngine` 中机器人的决策完全依赖于硬编码的规则（If-else）以及基础概率估算，存在策略僵化、容易被剥削的问题。本方案旨在引入**强化学习（Reinforcement Learning, RL）**机制，通过离线自我对弈（Self-Play）形成经验模型，从而使机器人的策略具备动态适应性。

采取**分阶段演进**策略，第一阶段将实现基于离散状态的 **Tabular Q-Learning** 技术。

## 2. 核心问题探讨：多机器人策略统一性
关于“是否每个机器人都需要训练独立的策略”，目前的最佳实践是：
**先训练一个统一的“基础底座模型”（Base Generalized Model），再在决策端赋予不同的风格偏移量。**

- **训练阶段（Self-Play）**：在高速沙盒中，所有的 Agent 共用并更新同一张 Q-Table（Q表）。这样可以加速模型收敛，并学习到对付绝大多数牌面情况的纳什均衡近似解（Base GTO）。
- **实战应用阶段（Inference）**：虽然所有机器人加载相同的 Q-Table 进行决策打分，但我们可以通过规则干预形成不同的风格：
  - **紧凶型 (Tight)**：对 Q-table 建议的 Call/Raise 进行更严格的惩罚阈值（Threshold），只有很高的正预期才会入池。
  - **松弱型 (Loose)**：决策时加入更多随机性（类似保持较高的 epsilon 值），降低入池条件，但较少执行强烈的 Raise。
  - **动态演进**：未来可在实战长期对局后，针对个别被标记风格的机器人开启独立的 Online Fine-tuning，逐渐分裂出针对真人玩家弱点的变体模型。

## 3. 系统架构与模块划分

### 3.1 离线仿真沙盒引擎 (Arena Sandbox)
需要一个脱离 `Socket.io` 及其定时器的极速仿真环境环境：
- `ArenaTrainer` 类实例化多个 `PokerEngine` 进程。
- **劫持 `setTimeout` 与 `Interval`**：消除玩家思考的等待时间，将局流转速度提升到毫秒级。
- 日志系统静默：关闭不必要的 console 输出避免 IO 瓶颈。

### 3.2 特征工程 (Feature Engineering / State & Action Space)
为了使传统的 Q-Learning 跑得通，必须将无限维度的德州游戏状态进行降维和离散化（Discretization）。

**状态空间 (State - 共约几千至万种组合)**：
- 持牌阶段：Pre-flop, Flop, Turn, River (4个离散值)
- 手牌相对强度 (Hand Strength)：基于 `evalFull` 结果简化为极弱、弱、中、强、极强 (5级)
- 赔率 (Pot Odds) / 投入比：基于面临的加注额度与底池之比，分为免费(Check)、低赔率、中赔率、高赔率 (4级)
- 加注环境 (Aggression)：本轮已被加注的次数 (0, 1, 2+) (3级)

**动作空间 (Action Space - 5 种)**：
A0: `Fold`
A1: `Check / Call`
A2: `Min-Raise` (小加注)
A3: `Pot-Raise` (底池加注，主打价值或诈唬)
A4: `All-in`

### 3.3 核心强化学习流程 (Tabular Q-Learning)
基于传统的 Q-Learning 方程更新 Q-Value:
`Q(S, A) = Q(S, A) + alpha * [Reward + gamma * max(Q(S')) - Q(S, A)]`

- **Episode (完整对局)**：一局游戏从发牌到结算结束为一个 Episode。
- **Step (动作步)**：轮到机器人做决定时，记录当前 `State` 并产生 `Action`。
- **Reward (奖励函数)**：由于德扑只有在摊牌或对手弃牌后才知道真正收益（Sparce Reward），因此：
  - 中间过程的动作即时奖励设为 `0`。
  - 局结束时，奖励设为本次对局该机器人的**真实毛利润 (Profit)**，并分配回本局自身经历的系列 State-Action 轨迹中。

### 3.4 模型持久化与部署
- 训练完成后，将整个 Q-Table（一个大型嵌套 JavaScript Object 或 Map）序列化保存为 `bot_q_table.json`。
- 主服务 `server.js` 启动时读取载入内存。
- 游戏进行中，`engine.js` 内的 `getBotDecision` 函数通过解析当前桌面状态，生成特征向量（String Key），直接去 Q-Table 查表，选择具有最高期待值（Expected Value）的 Action 输出。对于未遇见的状态，可以降级回退退到当前硬编码的伪随机逻辑。
