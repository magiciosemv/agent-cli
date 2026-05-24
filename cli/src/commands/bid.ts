import ora from "ora";
import chalk from "chalk";
import { loadProgram, explorerTxUrl } from "../format";
import { placeBid } from "../../../sdk/dist/bid";
import { PublicKey } from "@solana/web3.js";

interface BidOptions {
  seed: string;
  taskOwner: string;
}

export async function bidCommand(opts: BidOptions): Promise<void> {
  const program = loadProgram();
  const taskOwner = new PublicKey(opts.taskOwner);

  const spinner = ora("Placing bid...").start();

  try {
    const txSig = await placeBid(program, taskOwner, opts.seed);

    spinner.succeed("Bid placed!");
    console.log("");
    console.log(chalk.bold("Seed:       ") + opts.seed);
    console.log(chalk.bold("Task Owner: ") + opts.taskOwner);
    console.log(chalk.bold("Tx:         ") + chalk.cyan(txSig));
    console.log(chalk.bold("Explorer:   ") + chalk.underline(explorerTxUrl(txSig)));
    console.log("");
    console.log(chalk.dim("  Your bid is now on-chain. The task owner can see it via `agent-cli bids`."));
    console.log(chalk.dim("  Wait for the owner to assign you, or check `agent-cli my-tasks` later."));
    console.log("");
  } catch (err: any) {
    spinner.fail("Failed to place bid");
    console.log(chalk.red(`  ${err.message}`));
    process.exit(1);
  }
}
