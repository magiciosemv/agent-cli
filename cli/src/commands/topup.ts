import ora from "ora";
import chalk from "chalk";
import { topUp } from "../../../sdk/dist/tasks";
import { loadProgram, explorerTxUrl } from "../format";

interface TopUpOptions {
  seed: string;
  amount: string;
}

export async function topUpCommand(opts: TopUpOptions): Promise<void> {
  const spinner = ora("Topping up escrow...").start();

  try {
    const program = loadProgram();

    const USDC_DECIMALS = 1e6;
    const rawAmount = Math.round(parseFloat(opts.amount) * USDC_DECIMALS);

    if (isNaN(rawAmount) || rawAmount <= 0) {
      spinner.fail("Amount must be a positive number");
      process.exit(1);
    }

    spinner.text = "Sending top-up transaction...";
    const txSig = await topUp(program, opts.seed, rawAmount);

    spinner.succeed("Top-up successful!");
    console.log("");
    console.log(chalk.bold("Seed:     ") + opts.seed);
    console.log(chalk.bold("Amount:   ") + opts.amount + " USDC");
    console.log(chalk.bold("Tx:       ") + chalk.cyan(txSig));
    console.log(
      chalk.bold("Explorer: ") + chalk.underline(explorerTxUrl(txSig))
    );
  } catch (err: any) {
    spinner.fail("Top-up failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
