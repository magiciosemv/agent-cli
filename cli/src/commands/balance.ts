import chalk from "chalk";
import { loadProgram, loadWallet, explorerAddressUrl } from "../format";
import { getAllTasks } from "../../../sdk/dist/queries";
import { getAssociatedTokenAddress, getAccount } from "@solana/spl-token";
import { PublicKey } from "@solana/web3.js";

const TOKEN_PROGRAM_ID = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
);
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);

export async function balanceCommand(): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();
  const usdcMint = new PublicKey(
    process.env.USDC_MINT || "DASZZgiGiyRQeDFtbNqjaCvve1Jmw79yV1Hwe9aySWiN"
  );

  // Wallet USDC balance
  let walletBalance = 0;
  try {
    const ata = await getAssociatedTokenAddress(
      usdcMint,
      wallet.publicKey,
      false,
      TOKEN_PROGRAM_ID,
      ASSOCIATED_TOKEN_PROGRAM_ID
    );
    const account = await getAccount(program.provider.connection, ata);
    walletBalance = Number(account.amount);
  } catch {
    // no USDC token account
  }

  const walletUsdc = (walletBalance / 1e6).toFixed(4);

  console.log("");
  console.log(chalk.bold("Wallet"));
  console.log(chalk.bold("  Address:   ") + wallet.publicKey.toBase58());
  console.log(
    chalk.bold("  Explorer:  ") + chalk.underline(explorerAddressUrl(wallet.publicKey.toBase58()))
  );
  console.log(chalk.bold("  USDC:      ") + walletUsdc + " USDC");
  console.log("");

  // All tasks
  const tasks = await getAllTasks(program, wallet.publicKey);

  if (tasks.length === 0) {
    console.log(chalk.gray("  没有任务。使用 `agent-cli create` 创建一个。"));
    console.log("");
    return;
  }

  const totalEscrow = tasks.reduce((sum, t) => sum + t.escrowBalance, 0);

  console.log(chalk.bold(`Tasks (${tasks.length})`));
  console.log(
    "  " +
      chalk.gray(
        "Seed".padEnd(20) +
          "Status".padEnd(12) +
          "Escrow".padEnd(16) +
          "Runs"
      )
  );
  console.log("  " + chalk.gray("─".repeat(60)));

  for (const t of tasks) {
    const statusColor =
      t.status === "active"
        ? chalk.green
        : t.status === "paused"
          ? chalk.yellow
          : chalk.red;
    const escrowStr = (t.escrowBalance / 1e6).toFixed(4) + " USDC";
    console.log(
      "  " +
        t.seed.padEnd(20) +
        statusColor(t.status.padEnd(12)) +
        escrowStr.padEnd(16) +
        `${t.executionsDone}/${t.maxExecutions === 0 ? "∞" : t.maxExecutions}`
    );
  }

  console.log("  " + chalk.gray("─".repeat(60)));
  console.log(
    chalk.bold("  Total Escrow: ") + (totalEscrow / 1e6).toFixed(4) + " USDC"
  );
  console.log("");
}
