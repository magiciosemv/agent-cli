import ora from "ora";
import chalk from "chalk";
import { resolveDispute } from "../../../sdk/dist/dispute";
import { loadProgram, loadWallet, explorerTxUrl } from "../format";

interface ResolveOptions {
  seed: string;
  cycle: string;
  proverGuilty: string;
  taskOwner?: string;
  prover?: string;
  challenger?: string;
}

export async function resolveCommand(opts: ResolveOptions): Promise<void> {
  const program = loadProgram();
  const wallet = loadWallet();
  const { PublicKey } = await import("@solana/web3.js");

  const taskOwner = opts.taskOwner
    ? new PublicKey(opts.taskOwner)
    : wallet.publicKey;

  const prover = opts.prover
    ? new PublicKey(opts.prover)
    : wallet.publicKey;

  const challenger = opts.challenger
    ? new PublicKey(opts.challenger)
    : undefined;

  const guilty = opts.proverGuilty === "true";

  console.log(chalk.bold("Resolving Dispute"));
  console.log(`  Task Seed:     ${opts.seed}`);
  console.log(`  Cycle:         ${opts.cycle}`);
  console.log(`  Verdict:       ${guilty ? chalk.red("GUILTY") : chalk.green("INNOCENT")}`);
  console.log("");

  const spinner = ora("Submitting resolution...").start();

  try {
    const sig = await resolveDispute(program, {
      taskOwner,
      seed: opts.seed,
      cycle: parseInt(opts.cycle),
      proverGuilty: guilty,
      prover,
      challenger,
    });
    spinner.succeed("Dispute resolved");
    console.log(chalk.dim(`  Tx: ${explorerTxUrl(sig)}`));
  } catch (err: any) {
    spinner.fail("Resolution failed");
    console.error(chalk.red(err.message || err));
    process.exit(1);
  }
}
