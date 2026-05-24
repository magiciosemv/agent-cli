import ora from "ora";
import chalk from "chalk";
import { claimExecutionTimeout } from "../../../sdk/dist/dispute";
import { getTaskState } from "../../../sdk/dist/queries";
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

  // If --prover not specified, read lease_prover from on-chain task state
  let prover: any;
  if (opts.prover) {
    prover = new PublicKey(opts.prover);
  } else {
    const taskInfo = await getTaskState(program, taskOwner, opts.seed);
    if (taskInfo.leaseProver === PublicKey.default.toBase58()) {
      console.log(chalk.red("  Task has no assigned prover."));
      process.exit(1);
    }
    prover = new PublicKey(taskInfo.leaseProver);
    console.log(chalk.gray(`  Prover (auto-detected): ${prover.toBase58()}`));
  }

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
