import ora from "ora";
import chalk from "chalk";
import { getTaskState } from "../../../sdk/dist/queries";
import { PublicKey } from "@solana/web3.js";
import { loadProgram, loadWallet, explorerAddressUrl } from "../format";

interface StatusOptions {
  seed: string;
}

export async function statusCommand(opts: StatusOptions): Promise<void> {
  const spinner = ora("Fetching task status...").start();

  try {
    const program = loadProgram();
    const wallet = loadWallet();

    spinner.text = "Loading on-chain state...";
    const info = await getTaskState(program, wallet.publicKey, opts.seed);

    spinner.succeed("Task found!");
    console.log("");
    console.log(chalk.bold.underline("Task State"));
    console.log(chalk.bold("PDA:              ") + info.pda);
    console.log(chalk.bold("Owner:            ") + info.owner);
    console.log(chalk.bold("Prover:           ") + info.prover);
    console.log(chalk.bold("Seed:             ") + info.seed);
    console.log(chalk.bold("Task Type:        ") + info.taskType);
    console.log(chalk.bold("Schedule:         ") + info.schedule);
    console.log(
      chalk.bold("Status:           ") +
        (info.status === "active"
          ? chalk.green(info.status)
          : chalk.yellow(info.status))
    );
    console.log(
      chalk.bold("Base Fee:          ") +
        (info.baseFee / 1e6).toFixed(6) +
        " USDC (incl. " + info.includedTokens + " tokens)"
    );
    console.log(
      chalk.bold("Token Rate:        ") +
        (info.tokenRate / 1e6).toFixed(8) +
        " USDC/token"
    );
    console.log(
      chalk.bold("Max Fee/Exec:      ") +
        (info.maxFeePerExecution / 1e6).toFixed(6) +
        " USDC"
    );
    console.log(chalk.bold("Max Executions:   ") + info.maxExecutions);
    console.log(chalk.bold("Executions Done:  ") + info.executionsDone);
    console.log(
      chalk.bold("Escrow Balance:   ") +
        (info.escrowBalance / 1e6).toFixed(6) +
        " USDC"
    );

    // V2 fields (show if task has V2 data)
    const isV2 = info.frozenAmount > 0 ||
      info.leaseProver !== PublicKey.default.toBase58() ||
      info.lastExecutedAt > 0 ||
      info.status === "bidding" || info.status === "reBidding";

    if (isV2) {
      console.log("");
      console.log(chalk.bold.underline("V2 Details"));
      console.log(
        chalk.bold("Frozen Amount:     ") +
          (info.frozenAmount / 1e6).toFixed(6) +
          " USDC"
      );
      const leaseDisplay = info.leaseProver === PublicKey.default.toBase58()
        ? chalk.dim("none")
        : info.leaseProver;
      console.log(chalk.bold("Lease Prover:      ") + leaseDisplay);
      console.log(chalk.bold("Lease Expiry:      ") + (info.leaseExpiry > 0 ? `cycle ${info.leaseExpiry}` : chalk.dim("n/a")));
      console.log(
        chalk.bold("Last Executed:     ") +
          (info.lastExecutedAt > 0
            ? new Date(info.lastExecutedAt * 1000).toISOString()
            : chalk.dim("never"))
      );
      console.log(
        chalk.bold("User Failures:     ") +
          (info.consecutiveUserFailures >= 3
            ? chalk.red(info.consecutiveUserFailures)
            : info.consecutiveUserFailures)
      );
      if (info.timeoutThreshold > 0) {
        console.log(chalk.bold("Timeout Threshold: ") + info.timeoutThreshold + "s");
      }
    }

    console.log(
      chalk.bold("Explorer:         ") +
        chalk.underline(explorerAddressUrl(info.pda))
    );
  } catch (err: any) {
    spinner.fail("Failed to fetch task status");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
