import ora from "ora";
import chalk from "chalk";
import { loadProgram, explorerTxUrl } from "../format";
import { updateTask } from "../../../sdk/dist/update";

interface UpdateOptions {
  seed: string;
  leaseCycles?: string;
}

export async function updateCommand(opts: UpdateOptions): Promise<void> {
  const program = loadProgram();

  const leaseCycles = opts.leaseCycles ? parseInt(opts.leaseCycles, 10) : undefined;

  if (!leaseCycles) {
    console.log(chalk.red("  No parameters to update. Use --lease-cycles <number>"));
    process.exit(1);
  }

  const spinner = ora("Updating task...").start();

  try {
    const txSig = await updateTask(program, {
      seed: opts.seed,
      leaseCycles,
    });

    spinner.succeed("Task updated!");
    console.log("");
    console.log(chalk.bold("Seed:       ") + opts.seed);
    if (leaseCycles) {
      console.log(chalk.bold("Lease:      ") + leaseCycles + " cycles");
    }
    console.log(chalk.bold("Tx:         ") + chalk.cyan(txSig));
    console.log(chalk.bold("Explorer:   ") + chalk.underline(explorerTxUrl(txSig)));
    console.log("");
    console.log(chalk.dim("  Note: Existing bids have been cleared. Provers need to re-bid."));
    console.log("");
  } catch (err: any) {
    spinner.fail("Failed to update task");
    console.log(chalk.red(`  ${err.message}`));
    process.exit(1);
  }
}
