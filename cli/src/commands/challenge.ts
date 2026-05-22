import ora from "ora";
import chalk from "chalk";
import * as readline from "readline";
import * as crypto from "crypto";
import { PublicKey } from "@solana/web3.js";
import { challengeExecution } from "../../../sdk/dist/dispute";
import { getTaskState } from "../../../sdk/dist/queries";
import { loadProgram, loadWallet, explorerTxUrl } from "../format";

interface ChallengeOptions {
  seed: string;
  cycle: string;
  taskOwner?: string;
}

export async function challengeCommand(opts: ChallengeOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();
  const cycle = parseInt(opts.cycle, 10);

  if (isNaN(cycle) || cycle < 0) {
    console.error(chalk.red("Cycle must be a non-negative integer."));
    process.exit(1);
  }

  const taskOwner = opts.taskOwner
    ? new PublicKey(opts.taskOwner)
    : wallet.publicKey;

  const spinner = ora("Fetching task and execution details...").start();

  try {
    const taskInfo = await getTaskState(program, taskOwner, opts.seed);
    spinner.stop();

    console.log(chalk.bold.underline("Challenge Target"));
    console.log(chalk.bold("Task Seed:    ") + opts.seed);
    console.log(chalk.bold("Cycle:        ") + cycle);
    console.log(chalk.bold("Task Status:  ") + taskInfo.status);
    console.log(chalk.bold("Frozen:       ") + (taskInfo.frozenAmount / 1e6).toFixed(6) + " USDC");
    console.log("");

    console.log(chalk.yellow(`Dispute bond required: 10 USDC`));
    console.log("");

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const confirm = await new Promise<string>((resolve) => {
      rl.question(chalk.cyan("Proceed with challenge? (y/N): "), resolve);
    });
    rl.close();

    if (confirm.toLowerCase() !== "y") {
      console.log(chalk.dim("Challenge cancelled."));
      return;
    }

    // Generate evidence hash (placeholder — real evidence would come from off-chain verification)
    const evidenceHash = crypto.createHash("sha256")
      .update(`challenge:${opts.seed}:${cycle}:${Date.now()}`)
      .digest();

    const challengeSpinner = ora("Submitting challenge on-chain...").start();
    const txSig = await challengeExecution(program, {
      taskOwner,
      seed: opts.seed,
      cycle,
      evidenceHash,
    });

    challengeSpinner.succeed("Challenge submitted!");
    console.log(chalk.dim(`  Tx: ${txSig}`));
    console.log(chalk.dim(`  Explorer: ${explorerTxUrl(txSig)}`));
    console.log("");
    console.log(chalk.yellow("10 USDC dispute bond has been escrowed."));
    console.log(chalk.dim("An arbiter will review and resolve the dispute."));
  } catch (err: any) {
    spinner.fail("Challenge failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
