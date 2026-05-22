import ora from "ora";
import chalk from "chalk";
import { releaseFrozen, releaseFrozenCancelled } from "../../../sdk/dist/tasks-v2";
import { getTaskState } from "../../../sdk/dist/queries";
import { loadProgram, loadWallet, explorerTxUrl } from "../format";

interface ReleaseOptions {
  seed: string;
  taskOwner?: string;
}

export async function releaseCommand(opts: ReleaseOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();
  const { PublicKey } = await import("@solana/web3.js");

  const taskOwner = opts.taskOwner
    ? new PublicKey(opts.taskOwner)
    : wallet.publicKey;

  const spinner = ora("Checking task status...").start();

  try {
    const taskInfo = await getTaskState(program, taskOwner, opts.seed);
    const isCancelled = taskInfo.status === "cancelled";

    spinner.text = isCancelled
      ? "Releasing frozen funds from cancelled task to owner..."
      : "Releasing frozen funds to prover...";

    let sig: string;
    if (isCancelled) {
      sig = await releaseFrozenCancelled(program, taskOwner, opts.seed);
    } else {
      sig = await releaseFrozen(program, taskOwner, opts.seed);
    }

    spinner.succeed("Frozen funds released");
    console.log(chalk.dim(`  Tx: ${explorerTxUrl(sig)}`));
  } catch (err: any) {
    spinner.fail("Release failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
