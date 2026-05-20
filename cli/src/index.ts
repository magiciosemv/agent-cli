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
  .option("--fee <amount>", "USDC fee per execution (auto from model)")
  .option("--max-fee <amount>", "Max USDC fee per execution ceiling (auto from model)")
  .option("--max-runs <number>", "Maximum executions (0 = unlimited)", "0")
  .option("--prover <pubkey>", "Optional prover public key")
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

program.parse();
