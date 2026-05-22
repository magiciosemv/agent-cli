# Nexum Agent Protocol

An on-chain auditable Agent subscription execution protocol on Solana. Users lock USDC, define tasks, Agents execute off-chain, and each execution's result hash is written on-chain to form an immutable execution history.

## Architecture

```
┌─────────────────────────────────────┐
│           User / CLI                 │  ← TypeScript CLI (Commander.js)
├─────────────────────────────────────┤
│        Agent Executor               │  ← Off-chain Node.js process (cron)
├─────────────────────────────────────┤
│     Anchor Program (Solana)         │  ← On-chain state + settlement
├─────────────────────────────────────┤
│     SPL Token (USDC) Escrow         │  ← Fund custody
└─────────────────────────────────────┘
```

## Quick Start

### Prerequisites

- [Rust](https://rustup.rs/) (stable)
- [Solana CLI](https://docs.solanalabs.com/cli/install) (v1.18+)
- [Anchor](https://www.anchor-lang.com/docs/installation) (v0.31+)
- [Node.js](https://nodejs.org/) (v18+)
- [Yarn](https://yarnpkg.com/)

### Install & Build

```bash
git clone https://github.com/magiciosemv/agent-cli.git && cd agent-cli

# Install dependencies
yarn install
cd executor && npm install && cd ..
cd sdk && npm install && cd ..
cd cli && npm install && cd ..

# Build Anchor program
anchor build

# Build SDK
cd sdk && npm run build && cd ..

# Run tests (28 passing, 1 pending)
ANCHOR_PROVIDER_URL=http://127.0.0.1:8899 ANCHOR_WALLET=~/.config/solana/id.json npx ts-mocha -p ./tsconfig.json -t 1000000 "tests/**/*.ts"
```

### Environment Setup

Copy the example env files and fill in your keys:

```bash
cp .env.example .env
cp executor/.env.example executor/.env
```

**Root `.env`** — Solana RPC and proxy:

| Variable | Description |
|----------|-------------|
| `RPC_URL` | Solana RPC endpoint (Helius/QuickNode recommended) |
| `USDC_MINT` | USDC token mint address (devnet default provided) |
| `HTTP_PROXY` | HTTP proxy (optional, Node.js needs undici.ProxyAgent) |
| `HTTPS_PROXY` | HTTPS proxy (optional) |

**`executor/.env`** — LLM API keys:

| Variable | Description |
|----------|-------------|
| `DEEPSEEK_API_KEY` | DeepSeek API key (for deepseek-v4-flash/pro) |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com` |
| `GEMINI_API_KEY` | Google Gemini API key (for gemini-2.5-*) |
| `GEMINI_BASE_URL` | `https://generativelanguage.googleapis.com/v1beta/openai/` |
| `RPC_URL` | Solana RPC (same as root) |

### Deploy to Devnet

```bash
solana config set --url devnet
solana airdrop 2
# Use Helius RPC for reliable deployment
anchor deploy --provider.cluster https://devnet.helius-rpc.com/?api-key=<YOUR_KEY>
```

Deployed program: `GkjTQ6huSrT92RyDxGpQmB5Y4HrfEfEBE6wanhJZJpBX` (devnet)

## CLI Reference

```bash
# Interactive create (recommended)
agent-cli create
agent-cli create --seed my-task

# Direct create with all params
agent-cli create --seed sol-price --type llmAnalysis --schedule "*/5 * * * *" --deposit 10.0

# Check status
agent-cli status --seed sol-price

# View execution history (tokens, fee, API response hash)
agent-cli history --seed sol-price

# Wallet + escrow balances
agent-cli balance

# Top up escrow
agent-cli topup --seed sol-price --amount 5.0

# Pause / Resume
agent-cli pause --seed sol-price
agent-cli resume --seed sol-price

# Cancel and refund
agent-cli cancel --seed sol-price
```

Full CLI documentation: [docs/CLI.md](docs/CLI.md)

## Tiered Fee Pricing

```
fee = min(base_fee + max(0, tokens_used - included_tokens) * token_rate, max_fee_per_execution)
```

| Model | Provider | baseFee | includedTokens | tokenRate | maxFee |
|-------|----------|---------|----------------|-----------|--------|
| deepseek-v4-flash | DeepSeek | 0.003 | 1000 | 0.000002 | 0.02 |
| deepseek-v4-pro | DeepSeek | 0.01 | 1000 | 0.000008 | 0.08 |
| gemini-2.5-pro | Gemini | 0.01 | 1000 | 0.00001 | 0.10 |
| gemini-2.5-flash | Gemini | 0.003 | 1000 | 0.000003 | 0.03 |
| gemini-2.5-flash-lite | Gemini | 0.002 | 1000 | 0.000002 | 0.02 |

CLI auto-selects fee based on model. Use `--fee` for flat pricing, `--max-fee` to override the ceiling.

## Agent Executor

```bash
cd executor

# Run specific tasks
npx ts-node src/index.ts <seed1> [seed2] ...

# Auto-discover and run all active tasks
npx ts-node src/index.ts --all
```

Executor flow:
1. Reads on-chain `TaskState` (type, schedule, fee params)
2. Loads config from `executor/configs/{seed}.json`
3. Starts cron job per on-chain schedule
4. On each tick: guard check → execute task → store output → write hash on-chain
5. Guard protects prover: rejects if escrow insufficient or estimated cost exceeds max fee

## Task Config Examples

### llmAnalysis

```json
{
  "prompt": "Analyze this data and return JSON",
  "data_source": "https://example.com/data",
  "model": "deepseek-v4-flash",
  "output": { "storage": "local", "path": "./outputs/{seed}/output/{cycle}.json" }
}
```

### httpFetch

```json
{
  "url": "https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd",
  "method": "GET",
  "jq_query": ".solana.usd",
  "output": { "storage": "local", "path": "./outputs/{seed}/output/{cycle}.json" }
}
```

## On-Chain Program

### V1 Instructions

| Instruction | Description |
|------------|-------------|
| `create_task` | Create task + lock USDC in escrow |
| `record_execution` | Record result hash + API fingerprint + pay prover |
| `top_up` | Add USDC to escrow |
| `set_status` | Pause or resume |
| `cancel_and_refund` | Cancel + refund remaining USDC |

### V2 Instructions (Prover Market)

| Instruction | Description |
|------------|-------------|
| `register_prover` | Register prover with profile + reputation PDAs |
| `deposit_stake` | Deposit USDC into staking vault |
| `withdraw_stake` | Withdraw unlocked USDC from staking vault |
| `create_task_v2` | Create task with bidding mode support |
| `assign_task_lease` | Assign lease to winning prover (Bidding → Active) |
| `record_execution_v2` | Execute with exclusive prover check + frozen marking |
| `record_user_failure` | Record user-caused failure (increments counter) |
| `release_frozen` | Release frozen funds after freeze window |
| `release_frozen_cancelled` | Release frozen funds from cancelled task |
| `cancel_task_v2` | Cancel V2 task + refund (minus frozen) |
| `claim_lease_expiry` | Transition to ReBidding when lease expires |

### V2 Phase 3 (Challenge + Arbitration)

| Instruction | Description |
|------------|-------------|
| `init_arbiter_config` | Initialize 2/3 multisig arbiter config |
| `challenge_execution` | Challenge execution within freeze window |
| `resolve_dispute` | Arbiter resolves dispute (prover guilty/innocent) |
| `claim_execution_timeout` | Claim timeout penalty (permissionless) |
| `abandon_task` | Prover abandons after 3 consecutive user failures |

### State Machine

```
V1: Active ←→ Paused → Cancelled / Exhausted

V2: Bidding → Active → ReBidding (lease expired / timeout / challenge)
                  ↓
            LeaseExpired → ReBidding
                  ↓
            Cancelled (terminal)
                  ↓
            Exhausted (terminal)

Challenge: Active → Disputed → Resolved (ReBidding or back to Active)
```

### PDA Seeds

- **TaskState**: `[b"task", owner, user_seed_bytes]`
- **ExecutionRecord**: `[b"exec", task_pda, cycle_le_bytes]`
- **Escrow**: Standard SPL ATA owned by TaskState PDA

### Audit Trail

Each execution stores:
- `result_hash` — SHA-256 of executor output
- `api_response_hash` — SHA-256 of raw LLM API response (verifiable)
- `tokens_used` — actual token count from API
- `fee_paid` — dynamically computed via tiered formula

## Project Structure

```
programs/nexum/          Anchor program (Rust)
  src/
    lib.rs               Program entrypoint (21 instructions)
    state.rs             TaskState, ExecutionRecord, ProverProfile, ProverReputation, enums
    instructions/        21 instruction handlers (V1 + V2 + Phase 3)
    errors.rs            Custom error codes
    utils.rs             user_seed encoding
    reputation.rs        Reputation scoring (soft cap, floor, events)

executor/                Agent executor (Node.js)
  src/
    index.ts             Entry point
    executor.ts          Main cron loop
    executor-v2.ts       V2 executor (bidding + lease flow)
    guard.ts             x402 guard (balance + cost check)
    proxy-fetch.ts       Proxy-aware fetch
    tasks/               Task runners (LLM, HTTP)
    storage.ts           Output storage
    failures.ts          Failure logging for retry

sdk/                     TypeScript SDK
  src/
    pda.ts               PDA derivation
    tasks.ts             V1 task operations
    tasks-v2.ts          V2 task operations (bidding, lease, challenge)
    prover.ts            Prover registration + staking
    dispute.ts           Challenge + arbitration + timeout
    queries.ts           State queries

cli/                     CLI tool
  src/
    index.ts             Commander.js entry
    commands/            V1 + V2 commands (create/status/register/bid/assign/stake/...)
    format.ts            Wallet/program loader + explorer links

tests/
  nexum-v2-integration.ts   28 passing integration tests
```

## License

ISC
