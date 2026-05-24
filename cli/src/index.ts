#!/usr/bin/env node

import * as dotenv from "dotenv";
import * as path from "path";
// Load .env from project root + executor (two levels up from cli/dist/index.js)
const projectRoot = path.resolve(__dirname, "../..");
dotenv.config({ path: path.join(projectRoot, ".env") });
dotenv.config({ path: path.join(projectRoot, "executor/.env") });

import { Command } from "commander";
import { createCommand } from "./commands/create";
import { statusCommand } from "./commands/status";
import { historyCommand } from "./commands/history";
import { topUpCommand } from "./commands/topup";
import { pauseCommand } from "./commands/pause";
import { resumeCommand } from "./commands/resume";
import { cancelCommand } from "./commands/cancel";
import { balanceCommand } from "./commands/balance";
import { runCommand } from "./commands/run";
import { registerCommand } from "./commands/register";
import { stakeCommand } from "./commands/stake";
import { unstakeCommand } from "./commands/unstake";
import { reputationCommand } from "./commands/reputation";
import { bidCommand } from "./commands/bid";
import { bidsCommand } from "./commands/bids";
import { assignCommand } from "./commands/assign";
import { challengeCommand } from "./commands/challenge";
import { abandonCommand } from "./commands/abandon";
import { releaseCommand } from "./commands/release";
import { resolveCommand } from "./commands/resolve";
import { timeoutCommand } from "./commands/timeout";
import { cancelV2Command } from "./commands/cancel-v2";
import { hallCommand } from "./commands/hall";
import { myTasksCommand } from "./commands/my-tasks";
import { confirmCommand } from "./commands/confirm";
import { updateCommand } from "./commands/update";

const program = new Command();

program
  .name("nexum")
  .description("Nexum Agent Protocol CLI")
  .version("1.0.0");

// ─── create ──────────────────────────────────────────────
program
  .command("create")
  .description("Create a new agent task on-chain (interactive if params missing)")
  .option("--seed <seed>", "Unique task seed identifier")
  .option("--type <type>", 'Task type: "llmAnalysis" or "httpFetch"')
  .option("--schedule <schedule>", 'Cron schedule (e.g. "*/5 * * * *")')
  .option("--task-def <path>", "Path to task definition JSON (auto-generated if omitted)")
  .option("--deposit <amount>", "Initial USDC deposit (default: 10.0)")
  .option("--max-fee <amount>", "Max USDC fee per execution ceiling (auto from model)")
  .option("--max-runs <number>", "Maximum executions (0 = unlimited)", "0")
  .option("--lease-cycles <number>", "Lease cycles per prover (default: 100)", "100")
  .action(createCommand);

// ─── status ──────────────────────────────────────────────
program
  .command("status")
  .description("Show on-chain status of a task")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .action(statusCommand);

// ─── history ─────────────────────────────────────────────
program
  .command("history")
  .description("Show execution history for a task")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .option("--limit <number>", "Maximum number of records to show", "10")
  .action(historyCommand);

// ─── topup ───────────────────────────────────────────────
program
  .command("topup")
  .description("Top up a task's USDC escrow balance")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .requiredOption("--amount <amount>", "USDC amount to deposit")
  .action(topUpCommand);

// ─── pause ───────────────────────────────────────────────
program
  .command("pause")
  .description("Pause a running task")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .action(pauseCommand);

// ─── resume ──────────────────────────────────────────────
program
  .command("resume")
  .description("Resume a paused task")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .action(resumeCommand);

// ─── cancel ──────────────────────────────────────────────
program
  .command("cancel")
  .description("Cancel a task and refund remaining escrow")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .action(cancelCommand);

// ─── balance ──────────────────────────────────────────
program
  .command("balance")
  .description("Show wallet USDC balance and all task escrow balances")
  .action(balanceCommand);

// ─── run ──────────────────────────────────────────────
program
  .command("run")
  .description("Run a task once and exit (debug mode, no chain write)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .action(runCommand);

// ─── register ──────────────────────────────────────────
program
  .command("register")
  .description("Register as a Prover (creates on-chain profile + staking vault)")
  .option("--amount <amount>", "Initial USDC stake amount")
  .action(registerCommand);

// ─── stake ─────────────────────────────────────────────
program
  .command("stake")
  .description("Deposit USDC into staking vault")
  .requiredOption("--amount <amount>", "USDC amount to stake")
  .action(stakeCommand);

// ─── unstake ───────────────────────────────────────────
program
  .command("unstake")
  .description("Withdraw USDC from staking vault (must have no active leases)")
  .requiredOption("--amount <amount>", "USDC amount to withdraw")
  .action(unstakeCommand);

// ─── reputation ────────────────────────────────────────
program
  .command("reputation")
  .description("Show Prover reputation stats")
  .option("--prover <pubkey>", "Prover public key (defaults to self)")
  .action(reputationCommand);

// ─── hall ──────────────────────────────────────────────
program
  .command("hall")
  .description("View the Task Hall — all tasks available for bidding")
  .action(hallCommand);

// ─── bid ───────────────────────────────────────────────
program
  .command("bid")
  .description("Place a bid on a task (Prover operation)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .requiredOption("--task-owner <pubkey>", "Task owner public key")
  .action(bidCommand);

// ─── bids ──────────────────────────────────────────────
program
  .command("bids")
  .description("View all bids for a task (Owner operation)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .action(bidsCommand);

// ─── assign ────────────────────────────────────────────
program
  .command("assign")
  .description("Assign a task lease to a Prover (Owner operation)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .option("--prover <pubkey>", "Prover public key to assign (interactive if omitted)")
  .action(assignCommand);

// ─── confirm ───────────────────────────────────────────
program
  .command("confirm")
  .description("Confirm task assignment (Prover operation)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .requiredOption("--task-owner <pubkey>", "Task owner public key")
  .action(confirmCommand);

// ─── my-tasks ──────────────────────────────────────────
program
  .command("my-tasks")
  .description("View tasks where you are the lease prover")
  .action(myTasksCommand);

// ─── update ────────────────────────────────────────────
program
  .command("update")
  .description("Update task parameters (Owner, Bidding/ReBidding only)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .option("--lease-cycles <number>", "New lease cycles value")
  .action(updateCommand);

// ─── challenge ─────────────────────────────────────────
program
  .command("challenge")
  .description("Challenge an execution result (requires 10 USDC dispute bond)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .requiredOption("--cycle <cycle>", "Execution cycle number to challenge")
  .option("--task-owner <pubkey>", "Task owner public key (defaults to self)")
  .action(challengeCommand);

// ─── abandon ───────────────────────────────────────────
program
  .command("abandon")
  .description("Abandon a task (Prover, requires 3+ consecutive user failures)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .option("--task-owner <pubkey>", "Task owner public key (defaults to self)")
  .action(abandonCommand);

// ─── release ──────────────────────────────────────────
program
  .command("release")
  .description("Release frozen funds after freeze window expires")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .option("--task-owner <pubkey>", "Task owner public key (defaults to self)")
  .action(releaseCommand);

// ─── resolve ──────────────────────────────────────────
program
  .command("resolve")
  .description("Resolve a dispute (Arbiter operation)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .requiredOption("--cycle <cycle>", "Execution cycle number")
  .requiredOption("--prover-guilty <bool>", "Prover is guilty (true/false)")
  .option("--task-owner <pubkey>", "Task owner public key (defaults to self)")
  .option("--prover <pubkey>", "Prover public key (defaults to self)")
  .option("--challenger <pubkey>", "Challenger public key (for bounty distribution)")
  .action(resolveCommand);

// ─── timeout ──────────────────────────────────────────
program
  .command("timeout")
  .description("Claim execution timeout penalty")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .option("--task-owner <pubkey>", "Task owner public key (defaults to self)")
  .option("--prover <pubkey>", "Prover public key (defaults to self)")
  .action(timeoutCommand);

// ─── cancel-v2 ────────────────────────────────────────
program
  .command("cancel-v2")
  .description("Cancel a V2 task and refund remaining escrow (minus frozen)")
  .requiredOption("--seed <seed>", "Task seed identifier")
  .action(cancelV2Command);

program.parse();
