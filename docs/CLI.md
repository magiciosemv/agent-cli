# Agent CLI 使用指南

## 快速开始

所有配置已写入项目根目录 `.env`，命令行无需手动传环境变量。

```bash
agent-cli --help
```

## 指令一览

### 任务管理

| 指令 | 作用 |
|------|------|
| `create` | 创建链上任务（自动进入 Bidding 状态） |
| `hall` | 查看任务大厅（所有可竞价的任务） |
| `status` | 查看任务状态 |
| `history` | 查看执行历史 |
| `balance` | 查看钱包 + escrow 余额 |
| `topup` | 充值 escrow |
| `pause` | 暂停任务 |
| `resume` | 恢复任务 |
| `cancel` | 取消任务 + 退款 |
| `update` | 更新任务参数（lease_cycles） |
| `run` | 手动执行一次任务（调试用，不写链） |

### 竞价 + Prover 操作

| 指令 | 作用 |
|------|------|
| `bid` | 对任务出价（Prover 操作，写链上） |
| `bids` | 查看任务的所有出价（Owner 操作） |
| `assign` | 将任务分配给 Prover（Owner 操作） |
| `confirm` | 确认接单（Prover 操作） |
| `my-tasks` | 查看自己正在执行的任务 |
| `register` | 注册 Prover（创建 profile + reputation PDA） |
| `stake` | 质押 USDC 到 Staking Vault |
| `unstake` | 解锁并提取 USDC |
| `release` | 释放冻结资金（freeze window 过期后） |
| `cancel-v2` | 取消 V2 任务 + 退款（扣除冻结部分） |
| `reputation` | 查看 Prover 声誉分数 |

### Challenge + Arbitration

| 指令 | 作用 |
|------|------|
| `challenge` | 对执行结果提出挑战（需 10 USDC bond） |
| `resolve` | 仲裁者解决争议 |
| `timeout` | 声明执行超时（permissionless） |
| `abandon` | Prover 放弃任务（3次用户失败后） |

---

## create — 创建任务

创建链上任务，自动进入 Bidding 状态。任务自动进入任务大厅，所有 Prover 可见。

### 参数

| 参数 | 必填 | 说明 |
|------|:----:|------|
| `--seed` | 可选 | 任务唯一标识，最多 32 字节 |
| `--type` | 可选 | `llmAnalysis` 或 `httpFetch` |
| `--schedule` | 可选 | cron 表达式 |
| `--task-def` | 可选 | 任务配置 JSON 路径 |
| `--deposit` | 可选 | 初始 USDC 金额 |
| `--max-fee` | 可选 | 单次费用上限（覆盖模型默认值） |
| `--max-runs` | 可选 | 最大执行次数，`0` = 无限 |
| `--lease-cycles` | 可选 | 租约周期数，默认 100 |

### 阶梯定价（写死，用户不可改）

| 模型 | baseFee | includedTokens | tokenRate | maxFee |
|------|---------|----------------|-----------|--------|
| deepseek-v4-flash | 0.003 | 1000 | 0.000002 | 0.02 |
| deepseek-v4-pro | 0.01 | 1000 | 0.000008 | 0.08 |
| gemini-2.5-pro | 0.01 | 1000 | 0.00001 | 0.10 |
| gemini-2.5-flash | 0.003 | 1000 | 0.000003 | 0.03 |
| gemini-2.5-flash-lite | 0.002 | 1000 | 0.000002 | 0.02 |

`--max-fee` 可覆盖 maxFeePerExecution（不能低于 baseFee）。

### 示例

```bash
# 交互式创建（推荐）
agent-cli create

# 指定参数
agent-cli create --seed sol-price --type httpFetch --schedule "*/5 * * * *" --deposit 10.0

# 设置 lease-cycles 和 max-runs
agent-cli create --seed my-task --lease-cycles 20 --max-runs 100 --deposit 10.0
```

---

## hall — 任务大厅

查看所有 Bidding/ReBidding 状态的任务。任何人可执行。

```bash
agent-cli hall
```

**示例输出：**

```
Task Hall (3 tasks)
  Seed              Owner              Schedule      Escrow      Lease   Max Runs
  ─────────────────────────────────────────────────────────────────────────────────
  my-task           AbcD...xYz1        */5 * * * *   10.0 USDC   20      ∞
  news-bot          EfGh...wVu2        0 * * * *     5.0 USDC    10      100
  price-feed        IjKl...mNo3        */2 * * * *   20.0 USDC   50      200
```

---

## bid — 出价

Prover 对任务出价，链上创建 Bid PDA。

```bash
agent-cli bid --seed <task> --task-owner <owner地址>
```

| 参数 | 必填 | 说明 |
|------|:----:|------|
| `--seed` | 是 | 任务种子名称 |
| `--task-owner` | 是 | 任务 owner 的地址 |

**示例：**

```bash
agent-cli bid --seed my-task --task-owner CjnKTv7fxuEDU91n1nkcLe536kfbvV7o4cA9mJAA68Ue
```

---

## bids — 查看出价

Owner 查看任务的所有出价，包含 Prover 的声誉、质押、成功率等信息。

```bash
agent-cli bids --seed <task>
```

**示例输出：**

```
Bids for task "my-task" (2 bidders)
  Prover              Reputation  Stake       Success Rate  Executions
  ──────────────────────────────────────────────────────────────────────
  AbcD...xYz1         120         50.0 USDC   95% (19/20)   20
  EfGh...wVu2         100         10.0 USDC   -- (0/0)      0
```

---

## assign — 分配任务

Owner 将 Bidding 状态的任务分配给 Prover。`--prover` 可选，不传时交互式选择。

```bash
agent-cli assign --seed <task> --prover <prover地址>
agent-cli assign --seed <task>  # 交互式选择
```

| 参数 | 必填 | 说明 |
|------|:----:|------|
| `--seed` | 是 | 任务种子名称 |
| `--prover` | 可选 | Prover 地址，不传时显示列表交互选择 |

---

## confirm — 确认接单

Prover 确认接单。确认后超时计时开始，executor 开始执行任务。

```bash
agent-cli confirm --seed <task> --task-owner <owner地址>
```

| 参数 | 必填 | 说明 |
|------|:----:|------|
| `--seed` | 是 | 任务种子名称 |
| `--task-owner` | 是 | 任务 owner 的地址 |

---

## my-tasks — 我的任务

查看自己正在执行的所有任务。

```bash
agent-cli my-tasks
```

**示例输出：**

```
My Tasks (2)
  Seed              Status      Escrow      Executions  Lease Expiry
  ────────────────────────────────────────────────────────────────────
  my-task           active      8.5 USDC    15/20       cycle 20
  price-feed        active      15.0 USDC   5/50        cycle 50
```

---

## update — 更新任务参数

Owner 更新任务参数（仅 Bidding/ReBidding 状态）。

```bash
agent-cli update --seed <task> --lease-cycles 30
```

| 参数 | 必填 | 说明 |
|------|:----:|------|
| `--seed` | 是 | 任务种子名称 |
| `--lease-cycles` | 可选 | 新的 lease-cycles 值 |

---

## status — 查看任务状态

```bash
agent-cli status --seed <名称>
```

**示例输出（V2 任务）：**

```
Task State
PDA:              HauQ9Uk5mzccHKtkg545FUYvPrrNRKAJhqzrE2QQYuWJ
Owner:            CkCcK9HciuouCtSUvhDrRW3MNzq4ty2ZWvxbgU41uAsm
Prover:           CkCcK9HciuouCtSUvhDrRW3MNzq4ty2ZWvxbgU41uAsm
Seed:             v2-test-1
Task Type:        llmAnalysis
Schedule:         */2 * * * *
Status:           active
Base Fee:          0.003000 USDC (incl. 1000 tokens)
Token Rate:        0.00000200 USDC/token
Max Fee/Exec:      0.020000 USDC
Max Executions:   0
Executions Done:  0
Escrow Balance:   10.000000 USDC

V2 Details
Frozen Amount:     0.000000 USDC
Lease Prover:      CkCcK9HciuouCtSUvhDrRW3MNzq4ty2ZWvxbgU41uAsm
Lease Expiry:      n/a
Last Executed:     never
User Failures:     0
Timeout Threshold: 360s
```

---

## history — 查看执行历史

```bash
agent-cli history --seed <名称>
```

---

## balance — 查看余额

```bash
agent-cli balance
```

---

## topup — 充值 escrow

```bash
agent-cli topup --seed <名称> --amount <USDC数量>
```

---

## pause — 暂停任务

```bash
agent-cli pause --seed <名称>
```

---

## resume — 恢复任务

```bash
agent-cli resume --seed <名称>
```

---

## cancel — 取消任务 + 退款

```bash
agent-cli cancel --seed <名称>
```

---

## run — 手动执行一次任务

```bash
agent-cli run --seed <名称>
```

---

## register — 注册 Prover

```bash
agent-cli register
agent-cli register --amount 5.0
```

---

## stake — 质押 USDC

```bash
agent-cli stake --amount 1.0
```

---

## unstake — 提取 USDC

```bash
agent-cli unstake --amount 1.0
```

---

## reputation — 查看声誉

```bash
agent-cli reputation
agent-cli reputation --prover <地址>
```

---

## release — 释放冻结资金

```bash
agent-cli release --seed <名称>
```

---

## cancel-v2 — 取消 V2 任务

```bash
agent-cli cancel-v2 --seed <名称>
```

---

## timeout — 声明超时

```bash
agent-cli timeout --seed <名称>
```

---

## abandon — 放弃任务

```bash
agent-cli abandon --seed <名称>
```

---

## challenge — 挑战执行

```bash
agent-cli challenge --seed <名称> --cycle 0
```

---

## resolve — 仲裁解决

```bash
agent-cli resolve --seed <名称> --cycle 0 --prover-guilty false
```

---

## 完整竞价流程

```
1. Owner:  agent-cli create --seed my-task --deposit 10.0
           → Bidding, 进入任务大厅

2. Prover: agent-cli hall  (发现任务)
           agent-cli bid --seed my-task --task-owner <owner>
           → Bid PDA 写入链上

3. Owner:  agent-cli bids --seed my-task  (查看出价)
           agent-cli assign --seed my-task --prover <prover>
           → Active, Bid PDA 关闭

4. Prover: agent-cli confirm --seed my-task --task-owner <owner>
           → prover_confirmed = true, 超时开始计时

5. Executor 自动执行 → 冻结资金 → freeze window → 自动释放

6. Lease 到期 → claim_lease_expiry → 回大厅 或 Exhausted
```

---

## 状态机

```
Bidding ──assign──→ Active ──lease expired──→ ReBidding
                      │                         │
                      │ challenge               │ assign
                      ↓                         ↓
                   Disputed ←──resolve──────  Active
                      │
                      │ resolve (guilty)
                      ↓
                   ReBidding

Active ──cancel──→ Cancelled（终态）
Active ──exhaust──→ Exhausted（终态）
Active ──abandon──→ Cancelled（prover 放弃）
```

---

## 多钱包测试

```bash
# 生成测试钱包
solana-keygen new --outfile ~/test-wallets/owner.json --no-bip39-passphrase
solana-keygen new --outfile ~/test-wallets/prover.json --no-bip39-passphrase

# 窗口 A — Owner
export WALLET_PATH=~/test-wallets/owner.json

# 窗口 B — Prover
export WALLET_PATH=~/test-wallets/prover.json
```

---

## Executor

```bash
cd executor

# 执行指定任务
npx ts-node src/index.ts <seed1> [seed2] ...

# 自动发现并执行所有 active 任务（含自动释放 + 自动确认）
npx ts-node src/index.ts --all

# 单次执行（调试）
npx ts-node src/index.ts --once <seed>
```

---

## 环境变量

**根目录 `.env`：**

| 变量 | 说明 |
|------|------|
| `RPC_URL` | Solana RPC 端点 |
| `USDC_MINT` | USDC token 地址 |
| `HTTP_PROXY` / `HTTPS_PROXY` | 网络代理（可选） |

**`executor/.env`：**

| 变量 | 说明 |
|------|------|
| `DEEPSEEK_API_KEY` | DeepSeek API key |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` |
| `GEMINI_API_KEY` | Gemini API key |
| `GEMINI_BASE_URL` | Gemini base URL |
| `RPC_URL` | Solana RPC |

---

## 常见问题

**Q: `balance` 显示"没有任务"？**
A: 确保 SDK 已重新编译（`cd sdk && npm run build`）。

**Q: 出价后 Prover 怎么知道被选中？**
A: Prover 的 executor 自动轮询，被 assign 后下一次 tick 检测到并自动 confirm。

**Q: 超时怎么计算？**
A: 两段逻辑。未确认时：assign 后 5 分钟窗口，过期回大厅无惩罚。已确认时：从最后一次执行算起，超过 `timeout_threshold` 触发超时。

**Q: 资金什么时候释放？**
A: Freeze window（1 小时）过期后，executor 自动调用 `release_frozen`。也可手动调用。

**Q: lease_cycles 和 max-runs 的关系？**
A: `lease_cycles` 是单个 prover 的租约周期数。`max-runs` 是任务总执行次数。`max-runs > 0` 时必须 `>= lease_cycles`。lease 到期后 `max-runs` 递减。
