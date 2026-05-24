import chalk from "chalk";
import { loadProgram, loadWallet, explorerAddressUrl } from "../format";
import { getProverTasks } from "../../../sdk/dist/queries";

export async function myTasksCommand(): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();

  console.log("");
  console.log(chalk.bold("My Tasks"));

  const tasks = await getProverTasks(program, wallet.publicKey);

  if (tasks.length === 0) {
    console.log(chalk.gray("  No tasks assigned to you."));
    console.log("");
    return;
  }

  console.log(chalk.gray(`  ${tasks.length} task(s)\n`));
  console.log(
    "  " +
      chalk.gray(
        "Seed".padEnd(20) +
          "Status".padEnd(12) +
          "Escrow".padEnd(14) +
          "Executions".padEnd(14) +
          "Lease Expiry"
      )
  );
  console.log("  " + chalk.gray("─".repeat(70)));

  for (const t of tasks) {
    const statusColor =
      t.status === "active"
        ? chalk.green
        : t.status === "bidding" || t.status === "reBidding"
          ? chalk.yellow
          : chalk.red;

    const escrowStr = (t.escrowBalance / 1e6).toFixed(2) + " USDC";
    const execStr = `${t.executionsDone}/${t.maxExecutions === 0 ? "∞" : t.maxExecutions}`;
    const expiryStr = t.leaseExpiry > 0 ? `cycle ${t.leaseExpiry}` : "n/a";

    console.log(
      "  " +
        t.seed.padEnd(20) +
        statusColor(t.status.padEnd(12)) +
        escrowStr.padEnd(14) +
        execStr.padEnd(14) +
        expiryStr
    );
  }

  console.log("  " + chalk.gray("─".repeat(70)));
  console.log("");
}
