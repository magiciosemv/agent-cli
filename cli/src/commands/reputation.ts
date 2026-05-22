import ora from "ora";
import chalk from "chalk";
import { PublicKey } from "@solana/web3.js";
import { getProverProfile, getProverReputation } from "../../../sdk/dist/prover";
import { loadProgram, loadWallet, explorerAddressUrl } from "../format";

interface ReputationOptions {
  prover?: string;
}

export async function reputationCommand(opts: ReputationOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();

  const proverPubkey = opts.prover
    ? new PublicKey(opts.prover)
    : wallet.publicKey;

  const isSelf = proverPubkey.equals(wallet.publicKey);
  const spinner = ora(`Fetching reputation for ${isSelf ? "your wallet" : proverPubkey.toBase58().slice(0, 8) + "..."}...`).start();

  try {
    const [profile, reputation] = await Promise.all([
      getProverProfile(program, proverPubkey),
      getProverReputation(program, proverPubkey),
    ]);

    spinner.succeed("Prover data loaded");
    console.log("");
    console.log(chalk.bold.underline("Prover Profile"));
    console.log(chalk.bold("Wallet:           ") + profile.wallet);
    console.log(chalk.bold("PDA:              ") + profile.pda);
    console.log(
      chalk.bold("Status:           ") +
        (profile.isActive ? chalk.green("Active") : chalk.red("Inactive"))
    );
    console.log(
      chalk.bold("Total Staked:     ") +
        (profile.stakeAmount / 1e6).toFixed(6) + " USDC"
    );
    console.log(
      chalk.bold("Locked:           ") +
        (profile.lockedAmount / 1e6).toFixed(6) + " USDC"
    );
    console.log(
      chalk.bold("Available:        ") +
        ((profile.stakeAmount - profile.lockedAmount) / 1e6).toFixed(6) + " USDC"
    );

    console.log("");
    console.log(chalk.bold.underline("Reputation"));
    const scoreColor = reputation.score >= 100 ? chalk.green : reputation.score >= 50 ? chalk.yellow : chalk.red;
    console.log(chalk.bold("Score:            ") + scoreColor(reputation.score.toString()));
    console.log(chalk.bold("Total Executions: ") + reputation.totalExecutions);
    console.log(chalk.bold("Successful:       ") + reputation.successfulExecutions);

    const successRate = reputation.totalExecutions > 0
      ? ((reputation.successfulExecutions / reputation.totalExecutions) * 100).toFixed(1)
      : "N/A";
    console.log(chalk.bold("Success Rate:     ") + successRate + "%");

    console.log(chalk.bold("Challenges:       ") + reputation.challengeCount + ` (lost: ${reputation.challengeLost})`);
    console.log(chalk.bold("Timeouts:         ") + reputation.timeoutCount);
    console.log(chalk.bold("Abandons:         ") + reputation.abandonCount);

    if (reputation.lastUpdatedAt > 0) {
      const date = new Date(reputation.lastUpdatedAt * 1000);
      console.log(chalk.bold("Last Updated:     ") + date.toISOString());
    }

    console.log("");
    console.log(chalk.dim(`  Explorer: ${explorerAddressUrl(profile.pda)}`));
  } catch (err: any) {
    spinner.fail("Failed to fetch prover data");
    const msg = err.message || String(err);
    if (msg.includes("Account does not exist") || msg.includes("could not find account")) {
      console.error(chalk.yellow("Prover not registered. Run `agent-cli register` first."));
    } else {
      console.error(chalk.red(msg));
    }
    process.exit(1);
  }
}
