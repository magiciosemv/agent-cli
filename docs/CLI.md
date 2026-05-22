# Agent CLI 使用指南

## 快速开始

所有配置已写入项目根目录 `.env`，命令行无需手动传环境变量。

```bash
agent-cli --help
```

## 指令一览

### V1 指令

| 指令 | 作用 |
|------|------|
| `create` | 创建链上任务 |
| `run` | 手动执行一次任务（调试用，不写链） |
| `status` | 查看任务状态 |
| `history` | 查看执行历史 |
| `balance` | 查看钱包 + escrow 余额 |
| `topup` | 充值 escrow |
| `pause` | 暂停任务 |
| `resume` | 恢复任务 |
| `cancel` | 取消任务 + 退款 |

### V2 指令（Prover Market）

| 指令 | 作用 |
|------|------|
| `register` | 注册 Prover（创建 profile + reputation PDA） |
| `stake` | 质押 USDC 到 Staking Vault |
| `unstake` | 解锁并提取 USDC |
| `bid` | 对 Bidding 状态的任务出价 |
| `assign` | 将任务分配给 Prover（owner 操作） |
| `release` | 释放冻结资金（freeze window 过期后） |
| `cancel-v2` | 取消 V2 任务 + 退款（扣除冻结部分） |
| `reputation` | 查看 Prover 声誉分数 |

### V2 Phase 3 指令（Challenge + Arbitration）

| 指令 | 作用 |
|------|------|
| `challenge` | 对执行结果提出挑战 |
| `resolve` | 仲裁者解决争议 |
| `timeout` | 声明执行超时（permissionless） |
| `abandon` | Prover 放弃任务（3次用户失败后） |

---

## create — 创建任务

在链上创建 TaskState PDA，存入 USDC 到 escrow。支持两种模式：

### 交互模式（推荐）

只传 seed 或不传任何参数，CLI 会一步步引导你完成配置：

```bash
agent-cli create
agent-cli create --seed my-task
```

交互流程：
1. 输入任务名称（seed）
2. 选择任务类型（llmAnalysis / httpFetch）
3. 输入执行频率（cron 表达式，有默认值）
4. 配置任务内容（prompt、URL、model 等）
5. 自动保存配置文件到 `executor/configs/{seed}.json`
6. 自动根据模型确定阶梯定价（不需手动输入）
7. 输入存入金额（默认可跳过）
8. 提交链上交易

### 直接模式

完整传入所有参数，跳过交互直接执行：

```bash
agent-cli create --seed sol-price --type llmAnalysis --schedule "*/5 * * * *" --task-def ./configs/sol-price.json --deposit 10.0
```

| 参数 | 必填 | 说明 |
|------|:----:|------|
| `--seed` | 可选 | 任务唯一标识，最多 32 字节。不传则交互输入 |
| `--type` | 可选 | `llmAnalysis` 或 `httpFetch`。不传则交互选择 |
| `--schedule` | 可选 | cron 表达式。不传则交互输入，有默认值 |
| `--task-def` | 可选 | 任务配置 JSON 路径。不传则自动生成 |
| `--deposit` | 可选 | 初始 USDC 金额。不传则交互输入（默认可跳过） |
| `--fee` | 可选 | 自定义 base_fee（USDC），传入后退化为固定费用 |
| `--max-fee` | 可选 | 单次费用上限（USDC），覆盖模型默认值 |
| `--max-runs` | 可选 | 最大执行次数，`0` = 无限 |
| `--prover` | 可选 | 执行者地址，默认 = owner |

### 阶梯定价（Tiered Fee）

费用公式：`fee = min(base_fee + max(0, tokens_used - included_tokens) * token_rate, max_fee_per_execution)`

- **base_fee** — 每次执行基础费（USDC），覆盖 `included_tokens` 个 token
- **included_tokens** — 基础费包含的 token 数（默认 1000）
- **token_rate** — 超出部分每 token 单价（USDC）
- **max_fee_per_execution** — 单次执行费用上限（最坏情况）

当 `token_rate = 0` 时退化为固定费用，向后兼容。

CLI 按模型自动设置费率，无需手动输入：

| 模型 | Provider | baseFee | includedTokens | tokenRate | maxFee |
|------|----------|---------|----------------|-----------|--------|
| deepseek-v4-flash | DeepSeek | 0.003 | 1000 | 0.000002 | 0.02 |
| deepseek-v4-pro | DeepSeek | 0.01 | 1000 | 0.000008 | 0.08 |
| gemini-2.5-pro | Gemini | 0.01 | 1000 | 0.00001 | 0.10 |
| gemini-2.5-flash | Gemini | 0.003 | 1000 | 0.000003 | 0.03 |
| gemini-2.5-flash-lite | Gemini | 0.002 | 1000 | 0.000002 | 0.02 |

**示例：**

```bash
# 最简方式 — 交互式引导
agent-cli create

# 指定 seed，其余交互
agent-cli create --seed sol-price

# 完整参数，直接执行
agent-cli create --seed sol-price --type llmAnalysis --schedule "*/5 * * * *" --task-def ./configs/sol-price.json --deposit 10.0

# httpFetch 类型
agent-cli create --seed api-data --type httpFetch --schedule "0 * * * *" --task-def ./configs/api-data.json --deposit 5.0
```

---

## run — 手动执行一次任务

```bash
agent-cli run --seed <名称>
```

立即执行一次指定任务，执行完退出。**不写链**，结果只存本地，用于开发调试。

| 参数 | 必填 | 说明 |
|------|:----:|------|
| `--seed` | 是 | 任务种子名称 |

**示例：**

```bash
# 执行一次 httpsearch 任务
agent-cli run --seed httpsearch

# 执行一次 LLM 分析任务
agent-cli run --seed demo-llm
```

**示例输出：**

```
执行任务: httpsearch
工作目录: /home/magic/agent-cli/executor

Nexum Agent Executor starting...
[httpsearch] Task: type=httpFetch, schedule=*/2 * * * *
[httpsearch] Guard check (est. 0 tokens)...
[httpsearch] Running task (httpFetch)...
[httpsearch] Result stored locally (cycle #0, tokens: 0)
[httpsearch] Output: "..."
执行完成
```

**与 executor 的区别：**

| | `agent-cli run` | `executor --all` |
|---|---|---|
| 执行次数 | 一次 | 按 cron 循环 |
| 链上写入 | 不写 | 写入执行记录 |
| 用途 | 调试测试 | 生产运行 |
| 退出 | 自动退出 | 持续运行 |

---

## balance — 查看余额

```bash
agent-cli balance
```

显示钱包 USDC 余额和所有任务的 escrow 余额汇总。

**示例输出：**

```
Wallet
  Address:   CjnKTv7fxuEDU91n1nkcLe536kfbvV7o4cA9mJAA68Ue
  USDC:      960.0550 USDC

Tasks (23)
  Seed                Status      Escrow          Runs
  ────────────────────────────────────────────────────────────
  sol-price           active      10.0000 USDC    5/∞
  api-data            paused      5.0000 USDC     2/∞
  test-exhaust        exhausted   28.5000 USDC    3/3
  Total Escrow: 232.0000 USDC
```

---

## status — 查看任务状态

```bash
agent-cli status --seed <名称>
```

显示：PDA 地址、owner、prover、任务类型、调度 cron、当前状态、阶梯定价参数、余额、已执行次数。

**示例输出：**

```
Task State
PDA:              DHMv7jrv6vny34mripmxni5yokmUCsV4x4BU95LWZq3A
Owner:            CjnKTv7fxuEDU91n1nkcLe536kfbvV7o4cA9mJAA68Ue
Prover:           CjnKTv7fxuEDU91n1nkcLe536kfbvV7o4cA9mJAA68Ue
Seed:             demo-llm
Task Type:        llmAnalysis
Schedule:         */5 * * * *
Status:           active
Base Fee:          0.010000 USDC (incl. 1000 tokens)
Token Rate:        0.00000800 USDC/token
Max Fee/Exec:      0.080000 USDC
Max Executions:   100
Executions Done:  0
Escrow Balance:   10.000000 USDC
Explorer:         https://explorer.solana.com/address/...?cluster=devnet
```

---

## history — 查看执行历史

```bash
agent-cli history --seed <名称>
```

读取链上所有 ExecutionRecord PDA，显示每次执行的详情：

| 列 | 说明 |
|----|------|
| Cycle | 执行轮次编号 |
| Executed At | 执行时间（ISO 8601） |
| Result Hash | 结果哈希（sha256，截断显示） |
| CID | 结果存储地址 |
| Tokens | 本次执行消耗的 token 数 |
| Fee Paid | 本次实际支付的费用（USDC） |
| API CID | LLM API 原始响应的存储地址 |

**示例输出：**

```
Cycle   Executed At            Result Hash      CID                  Tokens      Fee Paid         API CID
----------------------------------------------------------------------------------------------------------------
0       2026-05-17T10:30:00Z   a1b2c3d4e5f6...  local                2350        0.012700 USDC    local
1       2026-05-17T10:35:00Z   f6e5d4c3b2a1...  local                180         0.010000 USDC    local
```

---

## topup — 充值 escrow

```bash
agent-cli topup --seed <名称> --amount <USDC数量>
```

从 owner 的 USDC 账户转入 escrow，增加任务余额。余额不足时 executor 无法执行（链上校验 `escrow >= 预估费用`）。

**示例：**

```bash
agent-cli topup --seed sol-price --amount 5.0
```

---

## pause — 暂停任务

```bash
agent-cli pause --seed <名称>
```

状态从 `active` 变为 `paused`。暂停期间 executor 触发执行时会被链上拒绝（校验 `status == Active`）。余额不动。

---

## resume — 恢复任务

```bash
agent-cli resume --seed <名称>
```

状态从 `paused` 变回 `active`，executor 恢复正常执行。

---

## cancel — 取消任务 + 退款

```bash
agent-cli cancel --seed <名称>
```

状态变为 `cancelled`（终态，不可逆），escrow 全额退回 owner 的 USDC 账户。链上账户保留不关闭，历史记录可查。

---

## 状态机

```
         resume
active ────────→ paused
  │                 │
  │    pause        │ cancel
  │←─────────────   │
  │                 ↓
  │  cancel      cancelled（终态）
  │                 ↑
  └─────────────────┘

active → exhausted（终态，自动触发）
  条件：max_executions > 0 且 executions_done >= max_executions
```

| 状态 | 是否终态 | 说明 |
|------|:--------:|------|
| `active` | 否 | 正常运行，executor 可执行 |
| `paused` | 否 | 暂停，executor 不执行 |
| `cancelled` | 是 | 手动取消，余额已退回 |
| `exhausted` | 是 | 自动触发，达到 max_executions |

---

## 任务配置 JSON

任务配置文件定义 executor 执行时的具体行为。文件哈希存链上，完整内容存本地。

### llmAnalysis 类型

抓取网页内容，发给 LLM 按指令分析，返回结果。

```json
{
  "prompt": "分析这个网页的内容，提取关键数据并返回 JSON 格式",
  "data_source": "https://example.com/data",
  "model": "gemini-2.5-flash",
  "api_key": "AIza...",
  "base_url": "https://generativelanguage.googleapis.com/v1beta/openai/",
  "output": {
    "storage": "local",
    "path": "./outputs/{seed}/output/{cycle}.json"
  }
}
```

| 字段 | 必填 | 说明 |
|------|:----:|------|
| `prompt` | 是 | LLM 分析指令，描述要提取什么、怎么格式化 |
| `data_source` | 否 | 先抓取这个 URL 的内容作为 LLM 上下文。不填则纯靠 prompt |
| `model` | 是 | LLM 模型名（见阶梯定价表） |
| `api_key` | 否 | API key，也可通过环境变量 `DEEPSEEK_API_KEY` / `GEMINI_API_KEY` 设置 |
| `base_url` | 否 | API base URL，也可通过环境变量 `DEEPSEEK_BASE_URL` / `GEMINI_BASE_URL` 设置 |
| `output.storage` | 否 | `local`（本地文件），默认 `local` |
| `output.path` | 否 | 输出路径，`{seed}` 和 `{cycle}` 自动替换 |

### httpFetch 类型

抓取 HTTP 接口，用 jq 风格查询提取数据。

```json
{
  "url": "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd",
  "method": "GET",
  "headers": { "Accept": "application/json" },
  "jq_query": ".solana.usd",
  "output": {
    "storage": "local",
    "path": "./outputs/{seed}/output/{cycle}.json"
  }
}
```

| 字段 | 必填 | 说明 |
|------|:----:|------|
| `url` | 是 | 要抓取的 URL |
| `method` | 是 | HTTP 方法（`GET`、`POST`） |
| `headers` | 否 | 请求头 |
| `jq_query` | 否 | 简单的 jq 风格点号查询，如 `.data.price`、`.solana.usd` |
| `output.storage` | 否 | `local`（本地文件） |
| `output.path` | 否 | 输出路径 |

### 存储目录结构

每次执行产生两个文件，分别存放结果和原始 API 响应：

```
outputs/{seed}/
├── output/{cycle}.json          ← 执行结果（executor 产出）
└── api-response/{cycle}.json    ← LLM API 原始响应（用于审计验证）
```

- **output/{cycle}.json** — executor 处理后的最终结果
- **api-response/{cycle}.json** — LLM API 返回的完整 JSON（含 usage.token），任何人可 hash 后与链上 `api_response_hash` 比对验证

---

## 环境变量（.env 文件）

从模板复制并填入你的 key：

```bash
cp .env.example .env
cp executor/.env.example executor/.env
```

CLI 启动时自动加载 `.env`。

**根目录 `.env`：**

| 变量 | 说明 |
|------|------|
| `RPC_URL` | Solana RPC 端点（建议 Helius/QuickNode） |
| `USDC_MINT` | USDC token 地址（devnet 有默认值） |
| `HTTP_PROXY` / `HTTPS_PROXY` | 网络代理（可选） |

**`executor/.env`：**

| 变量 | 说明 |
|------|------|
| `DEEPSEEK_API_KEY` | DeepSeek API key（deepseek-v4-flash/pro） |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` |
| `GEMINI_API_KEY` | Gemini API key（gemini-2.5-*） |
| `GEMINI_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta/openai/` |
| `RPC_URL` | Solana RPC（同根目录） |

---

## Executor（任务执行器）

CLI 只管创建/管理任务，Executor 才是真正干活的进程。

```bash
cd executor

# 执行指定任务
npx ts-node src/index.ts <seed1> [seed2] [seed3] ...

# 自动发现并执行所有 active 任务
npx ts-node src/index.ts --all
```

**示例：**

```bash
# 执行单个任务
npx ts-node src/index.ts demo-llm

# 同时执行多个任务
npx ts-node src/index.ts sol-price api-data news-summary

# 自动发现该钱包下所有 active 任务并执行
npx ts-node src/index.ts --all
```

Executor 启动后：
1. 按链上 `schedule`（cron）定时触发
2. 执行前 guard 检查：余额是否足够 + 预估费用是否超过 max_fee
3. 抓取网页 → 发给 LLM 分析（或 HTTP + jq 提取）
4. 结果存本地 `outputs/{seed}/output/{cycle}.json`，API 原始响应存 `outputs/{seed}/api-response/{cycle}.json`
5. 计算 `sha256(api_response_json)` 作为指纹
6. 结果哈希 + API 响应指纹写链上（`record_execution`），按阶梯公式扣 fee 给 prover

---

## 常见问题

**Q: 代理不生效？**
A: Node.js 原生 `fetch` 不走 HTTP_PROXY。CLI 已内置 `undici.ProxyAgent` 适配，确保 `.env` 里配了代理即可。

**Q: `fetch failed` 错误？**
A: 检查 `.env` 里的代理地址是否可用，RPC URL 是否正确。

**Q: `toArrayLike is not a function`？**
A: u64 参数需要 BN 对象。SDK 已修复，如遇到请重新编译 SDK。

**Q: 怎么改任务配置？**
A: 直接改 `executor/configs/{seed}.json`，下次 executor 触发时自动读取新配置。链上只存哈希，不影响。

**Q: 费用是怎么算的？**
A: 阶梯定价：基础费覆盖 1000 token，超出部分按 token 加收，有单次费用上限。详见 `create` 命令的阶梯定价表。如果传了 `--fee` 参数，则退化为固定费用。

**Q: 怎么验证链上记录的真实性？**
A: 从 `api-response/{cycle}.json` 读取完整 API 响应，计算 `sha256` 后与链上 `api_response_hash` 比对。一致则证明记录未被篡改。

**Q: Executor 显示 "Estimated cost exceeds max fee"？**
A: 预估 token 用量 × token_rate + base_fee 超过了 max_fee_per_execution。Guard 拒绝执行以保护 prover 不亏钱。解决方案：提高 max_fee 或减少 prompt 长度。

**Q: Executor 显示 "Insufficient escrow balance"？**
A: Escrow 余额不足以支付预估费用。用 `agent-cli topup --seed <名称> --amount <金额>` 充值。
