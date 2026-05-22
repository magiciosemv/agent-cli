import ora from "ora";
import chalk from "chalk";
import * as readline from "readline";
import { registerProver, depositStake } from "../../../sdk/dist/prover";
import { loadProgram, explorerTxUrl } from "../format";

interface RegisterOptions {
  amount?: string;
}

export async function registerCommand(opts: RegisterOptions): Promise<void> {
  const program = loadProgram();
  let amount: number;

  if (opts.amount) {
    amount = parseFloat(opts.amount);
  } else {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const answer = await new Promise<string>((resolve) => {
      rl.question(chalk.cyan("Initial stake amount (USDC, 0 to skip): "), resolve);
    });
    rl.close();
    amount = parseFloat(answer) || 0;
  }

  const spinner = ora("Registering prover on-chain...").start();

  try {
    spinner.text = "Creating ProverProfile + ProverReputation...";
    const regTx = await registerProver(program);
    spinner.succeed(`Prover registered! Tx: ${regTx}`);

    if (amount > 0) {
      const depositSpinner = ora(`Depositing ${amount} USDC to staking vault...`).start();
      const depositTx = await depositStake(program, Math.round(amount * 1e6));
      depositSpinner.succeed(`Stake deposited! Tx: ${depositTx}`);
    }

    console.log("");
    console.log(chalk.green("Prover registration complete."));
    console.log(chalk.dim(`  Explorer: ${explorerTxUrl(regTx)}`));
  } catch (err: any) {
    spinner.fail("Registration failed");
    const msg = err.message || String(err);
    if (msg.includes("already in use") || msg.includes("already been initialized")) {
      console.error(chalk.yellow("You are already registered as a prover."));
      console.log(chalk.dim("  Use `agent-cli stake --amount <N>` to add more stake."));
    } else {
      console.error(chalk.red(msg));
    }
    process.exit(1);
  }
}
