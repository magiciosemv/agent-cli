import ora from "ora";
import chalk from "chalk";
import * as readline from "readline";
import { getTaskState } from "../../../sdk/dist/queries";
import { loadProgram, loadWallet } from "../format";

interface BidOptions {
  seed: string;
  taskOwner?: string;
}

export async function bidCommand(opts: BidOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();

  const spinner = ora("Fetching bidding task details...").start();

  try {
    const { PublicKey } = await import("@solana/web3.js");
    const owner = opts.taskOwner
      ? new PublicKey(opts.taskOwner)
      : wallet.publicKey;

    // For bidding, the task owner might be someone else
    // We need to find the task by seed — for now, use taskOwner or self
    const taskInfo = await getTaskState(program, owner, opts.seed);
    spinner.stop();

    if (taskInfo.status !== "bidding" && taskInfo.status !== "reBidding") {
      console.log(chalk.yellow(`Task "${opts.seed}" is not in Bidding state (status: ${taskInfo.status}).`));
      console.log(chalk.dim("Only Bidding/ReBidding tasks accept quotes."));
      return;
    }

    console.log(chalk.bold.underline("Bidding Task"));
    console.log(chalk.bold("Task Seed:       ") + opts.seed);
    console.log(chalk.bold("Status:          ") + chalk.cyan(taskInfo.status));
    console.log(chalk.bold("Schedule:        ") + taskInfo.schedule);
    console.log(chalk.bold("Base Fee:        ") + (taskInfo.baseFee / 1e6).toFixed(6) + " USDC");
    console.log(chalk.bold("Max Fee/Exec:    ") + (taskInfo.maxFeePerExecution / 1e6).toFixed(6) + " USDC");
    console.log(chalk.bold("Token Rate:      ") + (taskInfo.tokenRate / 1e6).toFixed(8) + " USDC/token");
    console.log(chalk.bold("Max Executions:  ") + taskInfo.maxExecutions);
    console.log(chalk.bold("Escrow Balance:  ") + (taskInfo.escrowBalance / 1e6).toFixed(6) + " USDC");
    console.log("");

    // Show prover's reputation context
    try {
      const { getProverReputation } = require("../../../sdk/dist/prover");
      const rep = await getProverReputation(program, wallet.publicKey);
      console.log(chalk.dim(`Your reputation score: ${rep.score}`));
    } catch {
      console.log(chalk.dim("Your reputation: not registered yet"));
    }

    console.log("");
    console.log(chalk.yellow("To submit a quote, the Owner must call:"));
    console.log(chalk.dim(`  agent-cli assign --seed ${opts.seed} --prover <your-pubkey>`));
    console.log("");
    console.log(chalk.dim("Off-chain quote negotiation happens via WebSocket Relay (Phase 5)."));
    console.log(chalk.dim("For now, share your pubkey with the task Owner directly."));

  } catch (err: any) {
    spinner.fail("Failed to fetch task");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
