import chalk from "chalk";
import { loadProgram, explorerAddressUrl } from "../format";
import { getAllBiddingTasks } from "../../../sdk/dist/queries";

export async function hallCommand(): Promise<void> {
  const program = loadProgram();

  console.log("");
  console.log(chalk.bold("Task Hall"));

  const tasks = await getAllBiddingTasks(program);

  if (tasks.length === 0) {
    console.log(chalk.gray("  No tasks available for bidding."));
    console.log("");
    return;
  }

  console.log(chalk.gray(`  ${tasks.length} task(s) available\n`));

  for (const t of tasks) {
    const escrowStr = (t.escrowBalance / 1e6).toFixed(2) + " USDC";
    const statusColor = t.status === "bidding" ? chalk.green : chalk.yellow;

    console.log("  " + chalk.bold(t.seed));
    console.log("    Owner:      " + t.owner);
    console.log("    Schedule:   " + t.schedule);
    console.log("    Escrow:     " + escrowStr);
    console.log("    Lease:      " + (t.leaseCycles || 100) + " cycles");
    console.log("    Max Runs:   " + (t.maxExecutions === 0 ? "unlimited" : t.maxExecutions));
    console.log("    Status:     " + statusColor(t.status));
    console.log("");
    console.log(chalk.dim("    agent-cli bid --seed " + t.seed + " --task-owner " + t.owner));
    console.log("");
  }
}
