import ora from "ora";
import chalk from "chalk";
import { claimExecutionTimeout } from "../../../sdk/dist/dispute";
import { loadProgram, loadWallet, explorerTxUrl } from "../format";

interface TimeoutOptions {
  seed: string;
  taskOwner?: string;
  prover?: string;
}

export async function timeoutCommand(opts: TimeoutOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();
  const { PublicKey } = await import("@solana/web3.js");

  const taskOwner = opts.taskOwner
    ? new PublicKey(opts.taskOwner)
    : wallet.publicKey;

  const prover = opts.prover
    ? new PublicKey(opts.prover)
    : wallet.publicKey;

  console.log(chalk.bold("Claiming Execution Timeout"));
  console.log(`  Task Seed: ${opts.seed}`);
  console.log("");

  const spinner = ora("Submitting timeout claim...").start();

  try {
    const sig = await claimExecutionTimeout(program, {
      taskOwner,
      seed: opts.seed,
      prover,
    });
    spinner.succeed("Timeout claimed");
    console.log(chalk.dim(`  Tx: ${explorerTxUrl(sig)}`));
  } catch (err: any) {
    spinner.fail("Timeout claim failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
