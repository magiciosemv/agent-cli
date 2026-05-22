import ora from "ora";
import chalk from "chalk";
import { withdrawStake, getProverProfile } from "../../../sdk/dist/prover";
import { loadProgram, loadWallet, explorerTxUrl } from "../format";

interface UnstakeOptions {
  amount: string;
}

export async function unstakeCommand(opts: UnstakeOptions): Promise<void> {
  const amount = parseFloat(opts.amount);
  if (isNaN(amount) || amount <= 0) {
    console.error(chalk.red("Amount must be a positive number."));
    process.exit(1);
  }

  const program = loadProgram();
  const wallet = loadWallet();

  // Show available balance first
  const spinner = ora("Fetching prover profile...").start();

  try {
    const profile = await getProverProfile(program, wallet.publicKey);
    const available = profile.stakeAmount - profile.lockedAmount;

    spinner.stop();
    console.log(chalk.bold("Stake Info:"));
    console.log(`  Total Staked:  ${(profile.stakeAmount / 1e6).toFixed(6)} USDC`);
    console.log(`  Locked:        ${(profile.lockedAmount / 1e6).toFixed(6)} USDC`);
    console.log(`  Available:     ${(available / 1e6).toFixed(6)} USDC`);
    console.log("");

    if (amount * 1e6 > available) {
      console.error(chalk.red(`Insufficient available stake. You can withdraw up to ${(available / 1e6).toFixed(6)} USDC.`));
      process.exit(1);
    }

    const withdrawSpinner = ora(`Withdrawing ${amount} USDC from staking vault...`).start();
    const txSig = await withdrawStake(program, Math.round(amount * 1e6));
    withdrawSpinner.succeed(`Stake withdrawn!`);
    console.log(chalk.dim(`  Tx: ${txSig}`));
    console.log(chalk.dim(`  Explorer: ${explorerTxUrl(txSig)}`));
  } catch (err: any) {
    spinner.fail("Withdrawal failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
