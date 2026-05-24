import ora from "ora";
import chalk from "chalk";
import * as readline from "readline";
import { PublicKey } from "@solana/web3.js";
import { assignTaskLease } from "../../../sdk/dist/tasks-v2";
import { getProverProfile, getProverReputation } from "../../../sdk/dist/prover";
import { getTaskState } from "../../../sdk/dist/queries";
import { getTaskBids } from "../../../sdk/dist/bid";
import { loadProgram, loadWallet, explorerTxUrl } from "../format";

interface AssignOptions {
  seed: string;
  prover?: string;
}

export async function assignCommand(opts: AssignOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();

  let proverPubkey: PublicKey;

  if (opts.prover) {
    proverPubkey = new PublicKey(opts.prover);
  } else {
    // Interactive: show bids and let user choose
    const bids = await getTaskBids(program, wallet.publicKey, opts.seed);

    if (bids.length === 0) {
      console.log(chalk.yellow(`No bids for task "${opts.seed}".`));
      console.log(chalk.dim("  Provers can bid via: agent-cli bid --seed " + opts.seed + " --task-owner <owner>"));
      process.exit(1);
    }

    console.log(chalk.bold(`\nBids for "${opts.seed}" (${bids.length}):\n`));

    // Fetch prover info for each bid
    const bidChoices: { prover: string; reputation: string; stake: string }[] = [];
    for (let i = 0; i < bids.length; i++) {
      const bid = bids[i];
      let reputation = "--";
      let stake = "--";

      try {
        const proverPub = new PublicKey(bid.prover);
        const repPda = PublicKey.findProgramAddressSync(
          [Buffer.from("reputation"), proverPub.toBuffer()],
          program.programId
        )[0];
        const rep = await (program.account as any).proverReputation.fetch(repPda);
        reputation = String(rep.score.toNumber());
      } catch {}

      try {
        const proverPub = new PublicKey(bid.prover);
        const profPda = PublicKey.findProgramAddressSync(
          [Buffer.from("prover"), proverPub.toBuffer()],
          program.programId
        )[0];
        const prof = await (program.account as any).proverProfile.fetch(profPda);
        const available = prof.stakeAmount.toNumber() - prof.lockedAmount.toNumber();
        stake = (available / 1e6).toFixed(2) + " USDC";
      } catch {}

      const short = bid.prover.slice(0, 8) + "..." + bid.prover.slice(-4);
      console.log(`  ${i + 1}) ${short}  reputation: ${reputation}  stake: ${stake}`);
      bidChoices.push({ prover: bid.prover, reputation, stake });
    }

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise<string>((resolve) => {
      rl.question(chalk.cyan("\nSelect prover (number): "), resolve);
    });
    rl.close();

    const idx = parseInt(answer, 10) - 1;
    if (idx < 0 || idx >= bidChoices.length) {
      console.log(chalk.red("Invalid selection."));
      process.exit(1);
    }

    proverPubkey = new PublicKey(bidChoices[idx].prover);
  }

  const spinner = ora("Assigning task lease on-chain...").start();

  try {
    const txSig = await assignTaskLease(program, opts.seed, proverPubkey);

    spinner.succeed("Lease assigned!");
    console.log("");
    console.log(chalk.bold("Seed:       ") + opts.seed);
    console.log(chalk.bold("Prover:     ") + proverPubkey.toBase58());
    console.log(chalk.bold("Tx:         ") + chalk.cyan(txSig));
    console.log(chalk.bold("Explorer:   ") + chalk.underline(explorerTxUrl(txSig)));
    console.log("");
    console.log(chalk.dim("  Task is now Active. Prover needs to call `agent-cli confirm` to start."));
    console.log("");
  } catch (err: any) {
    spinner.fail("Assignment failed");
    console.log(chalk.red(`  ${err.message}`));
    process.exit(1);
  }
}
