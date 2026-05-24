import chalk from "chalk";
import { loadProgram, loadWallet } from "../format";
import { getTaskBids } from "../../../sdk/dist/bid";
import { getTaskState } from "../../../sdk/dist/queries";
import { PublicKey } from "@solana/web3.js";

interface BidsOptions {
  seed: string;
}

export async function bidsCommand(opts: BidsOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();

  console.log("");
  console.log(chalk.bold(`Bids for task "${opts.seed}"`));

  try {
    // Get task info first
    const taskInfo = await getTaskState(program, wallet.publicKey, opts.seed);

    if (taskInfo.status !== "bidding" && taskInfo.status !== "reBidding") {
      console.log(chalk.yellow(`  Task is not in Bidding state (status: ${taskInfo.status})`));
      console.log("");
      return;
    }

    // Get bids
    const bids = await getTaskBids(program, wallet.publicKey, opts.seed);

    if (bids.length === 0) {
      console.log(chalk.gray("  No bids yet."));
      console.log("");
      return;
    }

    console.log(chalk.gray(`  ${bids.length} bid(s)\n`));
    console.log(
      "  " +
        chalk.gray(
          "Prover".padEnd(16) +
            "Reputation".padEnd(12) +
            "Stake".padEnd(14) +
            "Success Rate".padEnd(14) +
            "Timeouts".padEnd(10) +
            "Executions"
        )
    );
    console.log("  " + chalk.gray("─".repeat(76)));

    for (const bid of bids) {
      // Fetch prover reputation and profile
      let reputation = "--";
      let stake = "--";
      let successRate = "--";
      let timeouts = "--";
      let executions = "--";

      try {
        const proverPub = new PublicKey(bid.prover);
        const [proverRepPda] = PublicKey.findProgramAddressSync(
          [Buffer.from("reputation"), proverPub.toBuffer()],
          program.programId
        );
        const rep = await (program.account as any).proverReputation.fetch(proverRepPda);
        reputation = String(rep.score.toNumber());
        executions = `${rep.successfulExecutions.toNumber()}/${rep.totalExecutions.toNumber()}`;
        if (rep.totalExecutions.toNumber() > 0) {
          successRate = `${Math.round((rep.successfulExecutions.toNumber() / rep.totalExecutions.toNumber()) * 100)}%`;
        }
        timeouts = String(rep.timeoutCount.toNumber());
      } catch {
        // Prover not registered or no reputation
      }

      try {
        const proverPub = new PublicKey(bid.prover);
        const [proverProfPda] = PublicKey.findProgramAddressSync(
          [Buffer.from("prover"), proverPub.toBuffer()],
          program.programId
        );
        const prof = await (program.account as any).proverProfile.fetch(proverProfPda);
        const available = prof.stakeAmount.toNumber() - prof.lockedAmount.toNumber();
        stake = (available / 1e6).toFixed(2) + " USDC";
      } catch {
        // Profile not found
      }

      const proverShort = bid.prover.slice(0, 6) + "..." + bid.prover.slice(-4);

      console.log(
        "  " +
          proverShort.padEnd(16) +
          reputation.padEnd(12) +
          stake.padEnd(14) +
          successRate.padEnd(14) +
          timeouts.padEnd(10) +
          executions
      );
    }

    console.log("  " + chalk.gray("─".repeat(76)));
    console.log("");
    console.log(chalk.dim("  To assign: agent-cli assign --seed " + opts.seed + " --prover <pubkey>"));
    console.log("");
  } catch (err: any) {
    console.log(chalk.red(`  Error: ${err.message}`));
    console.log("");
  }
}
