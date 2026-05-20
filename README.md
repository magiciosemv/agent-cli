# Nexum Agent Protocol

An on-chain auditable Agent subscription execution protocol on Solana. Users lock USDC, define tasks, Agents execute off-chain, and each execution's result hash is written on-chain to form an immutable execution history.

## Architecture

```
┌─────────────────────────────────────┐
│           User / CLI                 │  ← TypeScript CLI (Commander.js)
├─────────────────────────────────────┤
│        x402 Payment Layer           │  ← HTTP 402 protocol for M2M payments
├─────────────────────────────────────┤
│        Agent Executor               │  ← Off-chain Node.js process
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
# Clone
git clone <repo-url> && cd agent-cli

# Install JS dependencies
yarn install
cd executor && npm install && cd ..
cd sdk && npm install && cd ..
cd cli && npm install && cd ..

# Build Anchor program
anchor build

# Build SDK
cd sdk && npm run build && cd ..

# Run tests
anchor test
```

### Deploy to Devnet

```bash
# Configure Solana CLI for devnet
solana config set --url devnet

# Airdrop SOL (if needed)
solana airdrop 2

# Deploy
anchor deploy --provider.cluster devnet
```

### Environment Variables

| Variable | Description | Default |
|----------|-------------|---------|
| `RPC_URL` | Solana RPC endpoint | `https://api.devnet.solana.com` |
| `WALLET_PATH` | Path to wallet keypair JSON | `~/.config/solana/id.json` |
| `PROGRAM_ID` | Anchor program ID | From Anchor.toml |
| `USDC_MINT` | USDC token mint address | Required for SDK |
| `OPENAI_API_KEY` | OpenAI API key (for LLM tasks) | Optional |
| `TASK_SEEDS` | Comma-separated task seeds (executor) | Required for executor |

## CLI Reference

```bash
# Create a new task
nexum create \
  --seed sol-price-hourly \
  --type llm_analysis \
  --schedule "0 * * * *" \
  --task-def ./configs/sol-price.json \
  --deposit 1.0 \
  --fee 0.01 \
  --max-runs 100

# Show task status
nexum status --seed sol-price-hourly

# Show execution history
nexum history --seed sol-price-hourly --limit 10

# Top up escrow
nexum topup --seed sol-price-hourly --amount 5.0

# Pause / Resume
nexum pause --seed sol-price-hourly
nexum resume --seed sol-price-hourly

# Cancel and refund
nexum cancel --seed sol-price-hourly
```

## Task Definition Format

Task definitions are JSON files with extended configuration. The SHA256 hash is stored on-chain to lock the config.

### LlmAnalysis

```json
{
  "prompt": "Analyze the SOL/USDC price trend from the last hour",
  "data_source": "https://api.coingecko.com/api/v3/coins/solana",
  "model": "gpt-4o-mini",
  "output": {
    "storage": "local",
    "path": "./outputs/{user_seed}/{cycle}.json"
  }
}
```

### HttpFetch

```json
{
  "url": "https://api.coingecko.com/api/v3/coins/solana",
  "method": "GET",
  "headers": { "Accept": "application/json" },
  "jq_query": ".market_data.current_price.usd",
  "output": {
    "storage": "local",
    "path": "./outputs/{user_seed}/{cycle}.json"
  }
}
```

## Agent Executor

The executor is a Node.js process that reads on-chain task definitions, runs them on a cron schedule, stores results locally, and writes result hashes back on-chain.

```bash
# Start executor for one or more tasks
TASK_SEEDS=sol-price-hourly,sol-volume-daily \
OPENAI_API_KEY=sk-... \
RPC_URL=https://api.devnet.solana.com \
  cd executor && npm start
```

### How It Works

1. Reads `TaskState` from Solana (task type, schedule, fee)
2. Loads extended config from `./configs/{seed}.json`
3. Validates config hash matches on-chain `task_hash`
4. Starts a cron job per the on-chain schedule
5. On each tick: x402 guard check → execute task → store output → write hash on-chain
6. Failed on-chain writes are logged to `failures.jsonl` for retry

## On-Chain Program

### Instructions

| Instruction | Description |
|------------|-------------|
| `create_task` | Create task + lock USDC in escrow |
| `record_execution` | Record result hash + pay prover |
| `top_up` | Add more USDC to escrow |
| `set_status` | Pause or resume a task |
| `cancel_and_refund` | Cancel task + refund remaining USDC |

### State Machine

```
Active  ←→  Paused
  ↓            ↓
  └──→ Cancelled (terminal)
  ↓
Exhausted (terminal, auto-triggered)
```

### PDA Seeds

- **TaskState**: `[b"task", owner, user_seed_bytes]`
- **ExecutionRecord**: `[b"exec", task_pda, cycle_le_bytes]`
- **Escrow**: Standard SPL ATA owned by TaskState PDA

## Project Structure

```
programs/nexum/          Anchor program (Rust)
  src/
    lib.rs               Program entrypoint
    state.rs             TaskState, ExecutionRecord, enums
    instructions/        5 instruction handlers
    errors.rs            Custom error codes
    utils.rs             user_seed encoding

executor/                Agent executor (Node.js)
  src/
    index.ts             Entry point
    executor.ts          Main cron loop
    guard.ts             x402 payment middleware
    tasks/               Task runners (LLM, HTTP)
    storage.ts           Output storage
    failures.ts          Failure logging

sdk/                     TypeScript SDK
  src/
    pda.ts               PDA derivation
    tasks.ts             Task operations
    queries.ts           State queries

cli/                     CLI tool
  src/
    index.ts             Commander.js entry
    commands/            7 CLI commands
    format.ts            Wallet/program loader

tests/
  nexum.ts               Anchor integration tests
```

## License

ISC
