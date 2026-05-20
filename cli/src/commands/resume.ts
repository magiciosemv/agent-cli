import ora from "ora";
import chalk from "chalk";
import { setStatus } from "../../../sdk/dist/tasks";
import { loadProgram, explorerTxUrl } from "../format";

interface ResumeOptions {
  seed: string;
}

export async function resumeCommand(opts: ResumeOptions): Promise<void> {
  const spinner = ora("Resuming task...").start();

  try {
    const program = loadProgram();

    spinner.text = "Sending resume transaction...";
    const txSig = await setStatus(program, opts.seed, "active");

    spinner.succeed("Task resumed successfully!");
    console.log("");
    console.log(chalk.bold("Seed:     ") + opts.seed);
    console.log(chalk.bold("Status:   ") + chalk.green("active"));
    console.log(chalk.bold("Tx:       ") + chalk.cyan(txSig));
    console.log(
      chalk.bold("Explorer: ") + chalk.underline(explorerTxUrl(txSig))
    );
  } catch (err: any) {
    spinner.fail("Failed to resume task");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
