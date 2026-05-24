import ora from "ora";
import chalk from "chalk";
import { loadProgram, explorerTxUrl } from "../format";
import { confirmTask } from "../../../sdk/dist/confirm";
import { PublicKey } from "@solana/web3.js";

interface ConfirmOptions {
  seed: string;
  taskOwner: string;
}

export async function confirmCommand(opts: ConfirmOptions): Promise<void> {
  const program = loadProgram();
  const taskOwner = new PublicKey(opts.taskOwner);

  const spinner = ora("Confirming task...").start();

  try {
    const txSig = await confirmTask(program, taskOwner, opts.seed);
    spinner.succeed("Task confirmed!");
    console.log("");
    console.log(chalk.bold("Seed:       ") + opts.seed);
    console.log(chalk.bold("Tx:         ") + chalk.cyan(txSig));
    console.log(chalk.bold("Explorer:   ") + chalk.underline(explorerTxUrl(txSig)));
    console.log("");
    console.log(chalk.dim("  Timeout clock started. Begin executing the task."));
    console.log("");
  } catch (err: any) {
    spinner.fail("Failed to confirm task");
    console.log(chalk.red(`  ${err.message}`));
    process.exit(1);
  }
}
