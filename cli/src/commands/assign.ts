import ora from "ora";
import chalk from "chalk";
import * as readline from "readline";
import { PublicKey } from "@solana/web3.js";
import { assignTaskLease } from "../../../sdk/dist/tasks-v2";
import { getProverProfile, getProverReputation } from "../../../sdk/dist/prover";
import { getTaskState } from "../../../sdk/dist/queries";
import { loadProgram, loadWallet, explorerTxUrl } from "../format";
import { scoreQuote } from "../rfq-scorer";

interface AssignOptions {
  seed: string;
  prover?: string;
  leaseCycles?: string;
}

export async function assignCommand(opts: AssignOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();

  if (!opts.prover) {
    console.error(chalk.red("Please specify --prover <pubkey> to assign the lease."));
    console.log(chalk.dim("  Use `agent-cli bid --seed <name>` to see bidding tasks."));
    process.exit(1);
  }

  const prover = new PublicKey(opts.prover);
  const leaseCycles = parseInt(opts.leaseCycles || "100", 10);

  const spinner = ora("Fetching task and prover details...").start();

  try {
    const [taskInfo, profile, reputation] = await Promise.all([
      getTaskState(program, wallet.publicKey, opts.seed),
      getProverProfile(program, prover),
      getProverReputation(program, prover),
    ]);

    spinner.stop();

    if (taskInfo.status !== "bidding" && taskInfo.status !== "reBidding") {
      console.error(chalk.red(`Task "${opts.seed}" is not in Bidding state (status: ${taskInfo.status}).`));
      process.exit(1);
    }

    // Calculate prover score (RFQ §4.1: reputation*0.6 + price_advantage*0.4)
    const maxFee = taskInfo.maxFeePerExecution / 1e6;
    const score = scoreQuote(
      { fee: maxFee },
      reputation.score,
      maxFee
    );

    console.log(chalk.bold.underline("Assign Lease"));
    console.log(chalk.bold("Task Seed:       ") + opts.seed);
    console.log(chalk.bold("Prover:          ") + prover.toBase58());
    console.log(chalk.bold("Lease Cycles:    ") + leaseCycles);
    console.log("");
    console.log(chalk.bold.underline("Prover Info"));
    console.log(chalk.bold("Reputation:      ") + reputation.score);
    console.log(chalk.bold("Stake:           ") + (profile.stakeAmount / 1e6).toFixed(6) + " USDC");
    console.log(chalk.bold("Locked:          ") + (profile.lockedAmount / 1e6).toFixed(6) + " USDC");
    console.log(chalk.bold("RFQ Score:       ") + score.toFixed(3));
    console.log("");

    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const confirm = await new Promise<string>((resolve) => {
      rl.question(chalk.cyan("Confirm lease assignment? (y/N): "), resolve);
    });
    rl.close();

    if (confirm.toLowerCase() !== "y") {
      console.log(chalk.dim("Assignment cancelled."));
      return;
    }

    const assignSpinner = ora("Assigning task lease on-chain...").start();
    const txSig = await assignTaskLease(program, opts.seed, prover, leaseCycles);

    assignSpinner.succeed("Lease assigned!");
    console.log(chalk.dim(`  Tx: ${txSig}`));
    console.log(chalk.dim(`  Explorer: ${explorerTxUrl(txSig)}`));
  } catch (err: any) {
    spinner.fail("Assignment failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
