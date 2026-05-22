import ora from "ora";
import chalk from "chalk";
import * as readline from "readline";
import { PublicKey } from "@solana/web3.js";
import { abandonTask } from "../../../sdk/dist/dispute";
import { getTaskState } from "../../../sdk/dist/queries";
import { loadProgram, loadWallet, explorerTxUrl } from "../format";

interface AbandonOptions {
  seed: string;
  taskOwner?: string;
}

export async function abandonCommand(opts: AbandonOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();

  const taskOwner = opts.taskOwner
    ? new PublicKey(opts.taskOwner)
    : wallet.publicKey;

  const spinner = ora("Fetching task details...").start();

  try {
    const taskInfo = await getTaskState(program, taskOwner, opts.seed);
    spinner.stop();

    console.log(chalk.bold.underline("Abandon Task"));
    console.log(chalk.bold("Task Seed:    ") + opts.seed);
    console.log(chalk.bold("Status:       ") + taskInfo.status);
    console.log(chalk.bold("Frozen:       ") + (taskInfo.frozenAmount / 1e6).toFixed(6) + " USDC");
    console.log("");

    if (taskInfo.consecutiveUserFailures < 3) {
      console.error(chalk.red(`Cannot abandon: consecutive user failures = ${taskInfo.consecutiveUserFailures}, need >= 3.`));
      console.log(chalk.dim("The prover can only abandon after 3 consecutive user-caused failures."));
      process.exit(1);
    }

    console.log(chalk.yellow(`Consecutive user failures: ${taskInfo.consecutiveUserFailures} (threshold met)`));
    console.log(chalk.dim("Abandoning will: refund frozen to owner, unlock stake, no reputation penalty."));
    console.log("");

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const confirm = await new Promise<string>((resolve) => {
      rl.question(chalk.cyan("Confirm abandon? (y/N): "), resolve);
    });
    rl.close();

    if (confirm.toLowerCase() !== "y") {
      console.log(chalk.dim("Abandon cancelled."));
      return;
    }

    const abandonSpinner = ora("Submitting abandon on-chain...").start();
    const txSig = await abandonTask(program, {
      taskOwner,
      seed: opts.seed,
    });

    abandonSpinner.succeed("Task abandoned!");
    console.log(chalk.dim(`  Tx: ${txSig}`));
    console.log(chalk.dim(`  Explorer: ${explorerTxUrl(txSig)}`));
  } catch (err: any) {
    spinner.fail("Abandon failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
