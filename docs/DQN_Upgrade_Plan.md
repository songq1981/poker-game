# 深入探索：基于 Deep Q-Network (DQN) 的扑克 AI 升级方案

根据当前的对局观察，基于有限离散状态的 Q-Learning 表格法 (Q-Table) 已经遇到了明显的表达能力瓶颈。主要体现在：
1. **状态抽象过度**：为了控制表格大小（目前已收敛至 285 个有效状态），我们将胜率和 SPR (筹码底池比) 进行了极度粗糙的桶划分（例如 胜率 50%-75% 统归于一类）。这使得机器人无法区分边缘牌和强牌的细微差别，导致在翻牌后 (Post-flop) 缺乏细腻的操作空间，很难学会半诈唬 (Semi-bluff) 等高级技巧。
2. **缺乏泛化能力**：Q-Table 只能死记硬背它见过的具体网格化状态，无法将从“胜率 60%、SPR 2.5”学到的经验泛化到“胜率 61%、SPR 2.6”的相近状态中。

为了突破这一天花板，我们计划进入 **阶段二：深度强化学习 (Deep RL)**，使用神经网络取代静态 Q-Table，让机器人具备处理连续数值特征和非线性映射的能力。

---

## 拟定架构设计 (Neural Network Architecture)

我们计划引入 `@tensorflow/tfjs-node` 作为 Node.js 服务端深度学习引擎。

### 1. 连续状态向量空间 (Input Features)
由于神经网络不怕高维连续数据，我们将彻底抛弃原本的分类分级，转而提取最原始、最本质的归一化连续数值：
- **公共状态 (Public State)**
  - 当前对局阶段 (Game Stage)：[Preflop, Flop, Turn, River] 的 One-hot 编码 (4维)
  - 底池大小归一化 (Pot Size / Table Total Chips) (1维)
  - 桌面最大跟注额 (Max Bet / BB) (1维)
  - 公共牌面湿润度评分 (Board Texture Score) (1维)
- **个体私有状态 (Private State)**
  - 相对筹码深度 (My Chips / BB, My Chips / Pot) (2维)
  - 绝对手牌胜率 (Hand Strength 0.0 ~ 1.0，使用蒙特卡洛精确模拟) (1维)
  - 需要跟注的代价占比 (Cost to Call / Pot, Cost to Call / My Chips) (2维)

总计约 12-15 维的浮点数向量作为神经网络的输入 `[1, 15]`。

### 2. 连续动作决策空间 (Output Actions)
输出层的神经元数量维持与现有动作种类相同，但输出的是各个动作预期的 Q-Value 浮点数：
- `Q(Fold)`, `Q(Check/Call)`, `Q(Raise_Min)`, `Q(Raise_Pot)`, `Q(All-In)`
网络输出维度为 `[1, 5]`。

---

## DQN 核心机制的实现路径

### 机制一：经验回放池 (Experience Replay Buffer)
传统的即时更新会导致神经网络陷入震荡甚至灾难性遗忘。我们将在内存中维护一个定长队列 (例如保存最近 50,000 步的操作)。
- 每次采取动作后，记录格式为：`(State, Action_Index, Reward, Next_State, Is_Terminal)` 的五元组。
- 每次训练时，从该池子中**随机批量抽取 (Mini-batch)** 例如 64 条经验，打断数据间的时间相关性，放入神经网络进行反向传播更新。

### 机制二：目标网络隔离 (Target Network vs Policy Network)
为了防止“自己追着自己的尾巴咬”导致 Q 值爆炸，我们将引入双网络机制：
- **Policy Network (主网络)**：负责在对局中实时决定动作，并且每处理一个 Batch 就会更新一次权重。
- **Target Network (目标网络)**：负责在核心公式 $Q_{target} = R + \gamma \max Q(S')$ 中提供基准估算值。它的权重被锁死，每隔 N 局 (例如 1000 局) 才把主网络的参数硬拷贝过来同步一次。

---

## 实施计划安排 (Execution Steps)

1. **环境准备**：在当前项目中执行 `npm install @tensorflow/tfjs-node` 安装深度学习引擎。
2. **特征重构**：新建 `dqn_features.js`，将原本的粗糙分类转化为连续 float32 数组提取器。
3. **网络构建**：编写 `dqn_model.js`，定义包含 2-3 层全连接层 (Dense Layer) 以及 ReLU 激活函数的序贯模型 (Sequential Model)。
4. **离线重训引擎**：从零编写 `train_dqn.js`，挂载原本的 `test_arena.js` 沙盒。首先用之前的 500 万局回放数据执行预训练，然后开启带 Replay Buffer 的自我探索。
5. **线上热拔插**：修改 `engine.js`，使 DQN 机器人能读取训练好的 `model.json` 和 `weights.bin` 进行线上实战推断，并利用实战产生的新对局经验进行缓慢的在线微调 (Online Fine-tuning)。
