import ora from "ora";
import chalk from "chalk";
import { depositStake } from "../../../sdk/dist/prover";
import { loadProgram, explorerTxUrl } from "../format";

interface StakeOptions {
  amount: string;
}

export async function stakeCommand(opts: StakeOptions): Promise<void> {
  const amount = parseFloat(opts.amount);
  if (isNaN(amount) || amount <= 0) {
    console.error(chalk.red("Amount must be a positive number."));
    process.exit(1);
  }

  const spinner = ora(`Depositing ${amount} USDC to staking vault...`).start();

  try {
    const program = loadProgram();
    const txSig = await depositStake(program, Math.round(amount * 1e6));
    spinner.succeed(`Stake deposited!`);
    console.log(chalk.dim(`  Tx: ${txSig}`));
    console.log(chalk.dim(`  Explorer: ${explorerTxUrl(txSig)}`));
  } catch (err: any) {
    spinner.fail("Deposit failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
