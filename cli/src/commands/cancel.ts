import ora from "ora";
import chalk from "chalk";
import { cancelAndRefund } from "../../../sdk/dist/tasks";
import { loadProgram, explorerTxUrl } from "../format";

interface CancelOptions {
  seed: string;
}

export async function cancelCommand(opts: CancelOptions): Promise<void> {
  const spinner = ora("Cancelling task and refunding escrow...").start();

  try {
    const program = loadProgram();

    spinner.text = "Sending cancel transaction...";
    const txSig = await cancelAndRefund(program, opts.seed);

    spinner.succeed("Task cancelled and escrow refunded!");
    console.log("");
    console.log(chalk.bold("Seed:     ") + opts.seed);
    console.log(chalk.bold("Tx:       ") + chalk.cyan(txSig));
    console.log(
      chalk.bold("Explorer: ") + chalk.underline(explorerTxUrl(txSig))
    );
  } catch (err: any) {
    spinner.fail("Failed to cancel task");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
