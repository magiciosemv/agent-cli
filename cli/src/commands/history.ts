import ora from "ora";
import chalk from "chalk";
import { getTaskHistory } from "../../../sdk/dist/queries";
import { loadProgram, loadWallet } from "../format";

interface HistoryOptions {
  seed: string;
  limit?: string;
}

export async function historyCommand(opts: HistoryOptions): Promise<void> {
  const spinner = ora("Fetching execution history...").start();

  try {
    const program = loadProgram();
    const wallet = loadWallet();
    const limit = parseInt(opts.limit || "10", 10);

    spinner.text = "Loading execution records...";
    const records = await getTaskHistory(
      program,
      wallet.publicKey,
      opts.seed,
      limit
    );

    spinner.succeed(`Found ${records.length} execution(s)`);
    console.log("");

    if (records.length === 0) {
      console.log(chalk.yellow("No execution records found for this task."));
      return;
    }

    // Table header
    const cycleW = 8;
    const dateW = 22;
    const hashW = 16;
    const cidW = 20;
    const tokenW = 12;
    const feeW = 16;

    console.log(
      chalk.bold(
        "Cycle".padEnd(cycleW) +
          "Executed At".padEnd(dateW) +
          "Result Hash".padEnd(hashW) +
          "CID".padEnd(cidW) +
          "Tokens".padEnd(tokenW) +
          "Fee Paid".padEnd(feeW) +
          "API CID"
      )
    );
    console.log("-".repeat(cycleW + dateW + hashW + cidW + tokenW + feeW + 20));

    for (const rec of records) {
      const dateStr = new Date(rec.executedAt * 1000).toISOString();
      const feeStr = (rec.feePaid / 1e6).toFixed(6) + " USDC";
      const tokensStr = rec.tokensUsed ? String(rec.tokensUsed) : "-";
      const apiCidStr = rec.apiResponseCid || "-";
      const hashDisplay = rec.resultHash.length > 12
        ? rec.resultHash.slice(0, 12) + "..."
        : rec.resultHash;
      console.log(
        String(rec.cycle).padEnd(cycleW) +
          dateStr.padEnd(dateW) +
          hashDisplay.padEnd(hashW) +
          (rec.resultCid || "-").padEnd(cidW) +
          tokensStr.padEnd(tokenW) +
          feeStr.padEnd(feeW) +
          apiCidStr
      );
    }
  } catch (err: any) {
    spinner.fail("Failed to fetch execution history");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
