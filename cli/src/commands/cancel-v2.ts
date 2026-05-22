import ora from "ora";
import chalk from "chalk";
import { cancelTaskV2 } from "../../../sdk/dist/tasks-v2";
import { loadProgram, loadWallet, explorerTxUrl } from "../format";

interface CancelV2Options {
  seed: string;
}

export async function cancelV2Command(opts: CancelV2Options): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();

  console.log(chalk.bold("Cancel V2 Task"));
  console.log(`  Task Seed: ${opts.seed}`);
  console.log(chalk.dim("  Frozen funds will remain in escrow until released."));
  console.log("");

  const spinner = ora("Cancelling task...").start();

  try {
    const sig = await cancelTaskV2(program, opts.seed);
    spinner.succeed("Task cancelled");
    console.log(chalk.dim(`  Tx: ${explorerTxUrl(sig)}`));
  } catch (err: any) {
    spinner.fail("Cancel failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
