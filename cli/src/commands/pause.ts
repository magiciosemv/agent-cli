import ora from "ora";
import chalk from "chalk";
import { setStatus } from "../../../sdk/dist/tasks";
import { loadProgram, explorerTxUrl } from "../format";

interface PauseOptions {
  seed: string;
}

export async function pauseCommand(opts: PauseOptions): Promise<void> {
  const spinner = ora("Pausing task...").start();

  try {
    const program = loadProgram();

    spinner.text = "Sending pause transaction...";
    const txSig = await setStatus(program, opts.seed, "paused");

    spinner.succeed("Task paused successfully!");
    console.log("");
    console.log(chalk.bold("Seed:     ") + opts.seed);
    console.log(chalk.bold("Status:   ") + chalk.yellow("paused"));
    console.log(chalk.bold("Tx:       ") + chalk.cyan(txSig));
    console.log(
      chalk.bold("Explorer: ") + chalk.underline(explorerTxUrl(txSig))
    );
  } catch (err: any) {
    spinner.fail("Failed to pause task");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
