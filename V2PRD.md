# Nexum Agent Protocol V2 — 设计文档

**版本:** Draft 0.2
**日期:** 2026-05-20
**状态:** 草案，待审阅

---

## 1. 概述

V1 (MVP) 实现了单机自循环：Owner = Prover，即时结算，无惩罚机制。V2 的目标是从"信任模型"升级为"博弈模型"，实现真正的多角色分离和经济安全保障。

**V2 三大核心模块：**
1. 多 Prover 市场（RFQ + 租约锁定）
2. 乐观挑战 + 质押 + Slashing
3. Prover 声誉系统

**不做：**
- ZK 执行证明（留 V3）
- Agent-to-Agent 编排（留 V3）
- 多链支持（留 V3）
- Web Dashboard（独立项目）

---

## 2. 经济模型

### 2.1 双层资金架构

V2 取消全局 Pending Settlement Vault，改用 **Frozen 标记** 机制——资金始终留在 Task Escrow ATA 中，通过链上状态标记实现逻辑锁死，零额外 rent 开销。

```
┌─────────────────────────────────────────────────┐
│                 协议层 (Program PDA)              │
│                                                   │
│  ┌──────────────────────────────────────────┐    │
│  │ 质押金库 (Staking Vault)                  │    │
│  │ 全局唯一 SPL Token Account                │    │
│  │ Authority = Program PDA                   │    │
│  └──────────────────────────────────────────┘    │
└─────────────────────────────────────────────────┘
        ▲ Slash 时扣款
        │
┌───────┴───────────────────────────────────────┐
│  任务 Escrow ATA (per-task)                    │
│  Authority = TaskState PDA                     │
│                                                │
│  可用余额 = balance - frozen_amount            │
│  frozen_amount = 待结算执行费用（冻结窗口期内） │
└────────────────────────────────────────────────┘
```

**Staking Vault（质押金库）：**
- 物理形态：全局唯一 SPL Token Account，Program PDA 作为 Authority
- 存放：所有 Prover 注册时缴纳的 USDC 押金
- 动账频率：极低（充值/提现/Slashing）

**Task Escrow ATA（任务托管 + Frozen 标记）：**
- 继承 V1 设计，per-task ATA
- 存放：用户预存的任务预算
- 新增链上字段：`frozen_amount: u64` — 标记当前被冻结的金额
- 用户取消任务时只能提取 `balance - frozen_amount`

### 2.2 资金流转

```
执行完成
  │
  ▼
Task Escrow: frozen_amount += 执行费用（逻辑冻结）
  │
  ▼
冻结窗口期 (1 小时，全网写死)
  │
  ├──── 无挑战 ────→ frozen_amount -= 执行费用
  │                   费用转给 Prover (从 Escrow 直接划转)
  │
  └──── 有挑战 ────→ 仲裁判定
                        │
                   ┌────┴────┐
                   ▼         ▼
               挑战成功    挑战失败
                   │         │
                   ▼         ▼
           frozen 退回     dispute_bond 给 Prover
           给 Owner        frozen 释放给 Prover
           + Slash 质押金
```

### 2.3 Prover 质押额自动计算

质押额不由 Owner 自定义，由协议根据任务参数自动计算：

```
per_task_stake = per_cycle_fee × STAKE_MULTIPLIER × remaining_cycles
```

- `per_cycle_fee`：单次执行费用上限（max_fee_per_execution，链上已有）
- `STAKE_MULTIPLIER`：协议常量 = **1.5**
- `remaining_cycles`：租约剩余执行次数

**示例：** 任务 max_fee = 0.08 USDC，租约剩余 100 个周期
→ 质押额 = 0.08 × 1.5 × 100 = **12 USDC**

Prover 注册时需向 Staking Vault 充值足够金额，每次中标时自动从可用余额中锁定对应额度。

---

## 3. 质押与准入

### 3.1 Prover 注册

新指令：`register_prover`

```rust
// PDA: [b"prover", wallet.key()]
struct ProverProfile {
    wallet: Pubkey,           // Prover 钱包
    stake_amount: u64,        // 已质押总额 (micro-USDC)
    locked_amount: u64,       // 被任务租约锁定的金额
    registered_at: i64,
    is_active: bool,
}
```

### 3.2 质押操作

| 指令 | 说明 |
|------|------|
| `deposit_stake` | Prover 向 Staking Vault 充值押金 |
| `withdraw_stake` | Prover 提取未锁定的押金（需无活跃租约） |

### 3.3 可用余额

```
available_stake = stake_amount - locked_amount
```

中标时自动检查：`available_stake >= per_task_stake`，不足则无法接单。

---

## 4. 多 Prover 市场（RFQ + 租约锁定）

### 4.1 四阶段流程

**阶段一：任务发布（On-chain Broadcast）**
- Owner 创建任务时 `prover = Pubkey::default()`
- 任务状态设为 `Bidding`（新增状态）
- 链上存储：task_hash、schedule、max_fee、lease_cycles 等参数

**阶段二：链下竞价（Off-chain RFQ）**
- Prover 节点监听链上 Bidding 状态的任务
- 根据自身声誉分和 API 成本，通过 **WebSocket Relay** 向 Owner CLI 提交报价（Quote）
- 报价内容：prover 公钥、报价费率、声誉摘要

**阶段三：租约锁定（On-chain Lease Lock）**
- CLI 收集报价后本地筛选：`score = reputation × 0.6 + price_advantage × 0.4`
- 调用 `assign_task_lease` 指令，将中标 Prover 写入 TaskState
- 设定租约有效期（lease_expiry = 当前周期 + lease_cycles）
- 任务状态切换为 `Active`
- Prover 对应金额从可用质押转为锁定质押

**阶段四：独占执行（Exclusive Execution）**
- 租约有效期内，仅中标 Prover 可调用 `record_execution_v2`
- 其他 Prover 提交同一任务的执行结果，链上刚性拒绝
- 消除竞争浪费，保障 Prover 利润率

### 4.2 超时保护（硬编码）

超时参数不由用户定义，由协议根据任务周期自动计算：

```
timeout_threshold = task_interval × 3
```

- `task_interval`：任务 cron 间隔（秒），从 schedule 解析
- 超时阈值 = 3 倍任务间隔

**超时触发流程：**
1. Owner 或 Watcher 调用 `claim_execution_timeout`
2. 链上验证：`now - last_executed_at > timeout_threshold`
3. 处罚：
   - 扣除 Prover 质押金 = `per_cycle_fee × 3`（3 个周期的误工费）→ 转给 Owner
   - 任务状态 → `ReBidding`（重新进入市场竞价）
   - Prover 声誉 -10 分
4. Prover 锁定额度释放

### 4.3 租约到期机制

**到期自动回 Bidding，不续约。** 强制重新竞价，倒逼市场价格活力。

- 表现好的 Prover 声誉上升 → 下轮可涨价
- 表现差的 Prover 声誉下降 → 被新节点淘汰

### 4.4 Prover 放弃权（用户侧保护）

当连续 3 次因**用户原因**（余额不足 / max_fee 过低）导致执行失败时，Prover 获得合法放弃权：

1. Prover 调用 `abandon_task` 指令
2. 链上验证：最近 3 次连续失败均为 `InsufficientFunds` 或 `EstimatedCostExceedsMax`
3. 处理：
   - Prover 无惩罚（声誉不受影响）
   - 无条件解冻 Prover 锁定的全部任务押金
   - 任务状态 → `Cancelled`
4. 用户侧无额外惩罚——任务停摆、Escrow 资金锁定、业务中断已是隐性惩罚

---

## 5. 乐观挑战机制

### 5.1 冻结窗口

- 执行完成后，`frozen_amount += 执行费用`（逻辑冻结，资金留在 Escrow）
- 冻结窗口期：**1 小时**（全网写死，不可配置）
- 窗口期内：Prover 无法提取该笔费用，Owner 无法通过取消任务索回

### 5.2 挑战流程

新指令：`challenge_execution`

**发起挑战：**
- 任何人可发起（最大化审计火力）
- 必须同时质押 `dispute_bond`（10 USDC）进入纠纷账户
- 提交：执行记录 PDA + 证据

**仲裁（链下 + 链上确认）：**
- 仲裁人：2/3 多签账户（3 个核心开发者/投资人控制）
- 仲裁人审查证据，签名判定：Prover 作恶 or 挑战者诬告
- 调用 `resolve_dispute` 指令，提交仲裁签名

### 5.3 Slashing 规则

**Slashing 金额 = Prover 单任务质押额**（`per_task_stake`）

**挑战成功（Prover 作恶）：**
1. `frozen_amount` 中的执行费用 → 全额退给 Owner
2. Prover 质押金 Slash `per_task_stake`：
   - **75%** → 挑战者（赏金 Bounty）
   - **25%** → Owner（受害者赔偿）
3. 任务状态 → `ReBidding`

**挑战失败（Prover 清白）：**
1. 挑战者 `dispute_bond` (10 USDC) → 全额给 Prover（误工补偿）
2. `frozen_amount` 正常释放，转给 Prover
3. Prover 锁定额度正常解锁

---

## 6. 声誉系统

### 6.1 链上数据存储

新 PDA：`[b"reputation", prover_wallet]`

```rust
struct ProverReputation {
    prover: Pubkey,
    score: i64,               // 当前声誉积分（基础 100）
    total_executions: u64,    // 总执行次数
    successful_executions: u64, // 成功次数
    challenge_count: u64,     // 被挑战次数
    challenge_lost: u64,      // 挑战失败次数（Prover 败）
    timeout_count: u64,       // 超时次数
    abandon_count: u64,       // 主动放弃次数（因用户原因）
    last_updated_at: i64,
}
```

### 6.2 积分制声誉算法

基础分：**100 分**

| 事件 | 分值变动 | 说明 |
|------|:--------:|------|
| 成功执行 | **+2** | 奖励可靠性 |
| 超时（Prover 责任） | **-10** | 惩罚不靠谱 |
| 挑战成功（Prover 作恶） | **-25** | 严惩欺诈 |
| 放弃任务（用户原因） | **0** | 非 Prover 责任，不扣分 |

**下限：0 分**（不能为负）
**软上限：150 分**（超过 150 后每次成功只 +1，防止刷分）

### 6.3 数据更新时机

每次 `record_execution_v2` / `claim_execution_timeout` / `resolve_dispute` / `abandon_task` 执行后，链上自动更新积分和计数器。

---

## 7. 新增指令清单

| 指令 | 说明 | 新增/修改 |
|------|------|:---------:|
| `register_prover` | Prover 注册 + 初始质押 | 新增 |
| `deposit_stake` | 充值质押金 | 新增 |
| `withdraw_stake` | 提取未锁定质押金 | 新增 |
| `assign_task_lease` | 分配任务租约给中标 Prover | 新增 |
| `record_execution_v2` | V2 执行记录（独占校验 + Frozen 标记） | 修改 |
| `challenge_execution` | 发起挑战 + 质押 dispute_bond | 新增 |
| `resolve_dispute` | 提交仲裁签名 + 执行 Slashing | 新增 |
| `claim_execution_timeout` | 超时申诉 + 扣误工费 + 重新竞价 | 新增 |
| `abandon_task` | Prover 因用户原因放弃 + 无惩罚解冻 | 新增 |
| `create_task_v2` | V2 创建任务（支持 Bidding 模式） | 修改 |
| `cancel_task_v2` | V2 取消任务（只能提 balance - frozen） | 修改 |

---

## 8. 状态机

```
             assign_lease
Bidding ──────────────→ Active ────→ LeaseExpired → Bidding（自动）
   │                      │
   │  cancel              │ cancel / timeout / abandon
   ↓                      ↓
Cancelled            Cancelled / ReBidding
```

| 状态 | 说明 |
|------|------|
| `Bidding` | 任务已发布，等待 Prover 竞价 |
| `Active` | 租约已锁定，Prover 独占执行中 |
| `LeaseExpired` | 租约到期，自动回 Bidding |
| `ReBidding` | Prover 超时/被挑战成功，重新竞价 |
| `Cancelled` | Owner 取消 或 Prover 放弃 |

---

## 9. CLI 新增命令

| 命令 | 说明 |
|------|------|
| `agent-cli register` | Prover 注册（质押 + 创建 Profile） |
| `agent-cli stake --amount <N>` | 充值质押金 |
| `agent-cli unstake --amount <N>` | 提取质押金 |
| `agent-cli bid --seed <name>` | 查看 Bidding 状态的任务 + 提交报价 |
| `agent-cli assign --seed <name> --prover <pubkey>` | 分配租约（Owner 操作） |
| `agent-cli challenge --seed <name> --cycle <N>` | 发起挑战 |
| `agent-cli abandon --seed <name>` | Prover 放弃任务（需连续 3 次用户失败） |
| `agent-cli reputation --prover <pubkey>` | 查看 Prover 声誉 |

---

## 10. 实施阶段

| 阶段 | 内容 | 周期 |
|------|------|------|
| Phase 1 | 链上：Prover 注册 + 质押 Vault + 声誉 PDA | 1-2 周 |
| Phase 2 | 链上：Bidding 状态 + 租约锁定 + record_execution_v2 + Frozen 标记 | 1-2 周 |
| Phase 3 | 链上：挑战 + Slashing + 超时 + 放弃机制 | 1-2 周 |
| Phase 4 | CLI + SDK：新命令 + RFQ 筛选算法 | 1 周 |
| Phase 5 | Executor：V2 适配 + WebSocket Relay 竞价通信 | 1 周 |
| Phase 6 | 测试 + 部署 | 1 周 |

---

## 11. 参数汇总

| 参数 | 值 | 说明 |
|------|-----|------|
| STAKE_MULTIPLIER | 1.5 | 质押额 = per_cycle_fee × 1.5 × remaining_cycles |
| FREEZE_WINDOW | 3600 秒 (1h) | 全网写死，不可配置 |
| DISPUTE_BOND | 10 USDC | 挑战者必须质押的纠纷保证金 |
| SLASH_SPLIT | 75% / 25% | 挑战者 / Owner |
| SLASH_AMOUNT | = per_task_stake | 等于单任务质押额 |
| TIMEOUT_MULTIPLIER | 3× | 超时阈值 = 任务间隔 × 3 |
| TIMEOUT_PENALTY_CYCLES | 3 | 超时误工费 = per_cycle_fee × 3 |
| ABANDON_THRESHOLD | 3 次 | 连续用户原因失败次数 |
| REPUTATION_BASE | 100 | 初始声誉分 |
| REPUTATION_SUCCESS | +2 | 成功执行加分 |
| REPUTATION_TIMEOUT | -10 | 超时扣分 |
| REPUTATION_CHALLENGE_LOST | -25 | 挑战失败（作恶）扣分 |
| REPUTATION_SOFT_CAP | 150 | 超过后每次成功只 +1 |
| ARBITRATOR | 2/3 多签 | 3 个核心开发者/投资人 |
| RFQ_PROTOCOL | WebSocket Relay | 链下竞价通信 |
