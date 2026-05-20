import { Program, AnchorProvider } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { getAccount } from "@solana/spl-token";

export class InsufficientFundsError extends Error {
  constructor(taskPda: PublicKey) {
    super(`Insufficient funds for task ${taskPda.toBase58()}`);
    this.name = "InsufficientFundsError";
  }
}

export class TaskNotActiveError extends Error {
  constructor(taskPda: PublicKey, status: string) {
    super(`Task ${taskPda.toBase58()} is not active (status: ${status})`);
    this.name = "TaskNotActiveError";
  }
}

export class EstimatedCostExceedsMaxError extends Error {
  constructor(taskPda: PublicKey, uncappedCost: number, maxFee: number) {
    // Values are in micro-USDC (1e-6), convert to USDC for display
    const costUsdc = (uncappedCost / 1e6).toFixed(6);
    const maxUsdc = (maxFee / 1e6).toFixed(6);
    super(
      `Estimated cost (${costUsdc} USDC) exceeds max fee (${maxUsdc} USDC) for task ${taskPda.toBase58()}`
    );
    this.name = "EstimatedCostExceedsMaxError";
  }
}

export async function x402Guard(
  program: Program<any>,
  taskPda: PublicKey,
  estimatedTokens?: number,
): Promise<boolean> {
  const taskState = await (program.account as any).taskState.fetch(taskPda);

  // Check task status
  if (!("active" in taskState.status)) {
    const status = Object.keys(taskState.status)[0];
    throw new TaskNotActiveError(taskPda, status);
  }

  // Compute estimated fee using tiered formula
  const baseFee = taskState.baseFee.toNumber();
  const includedTokens = taskState.includedTokens.toNumber();
  const tokenRate = taskState.tokenRate.toNumber();
  const maxFee = taskState.maxFeePerExecution.toNumber();

  let estimatedFee: number;
  if (tokenRate === 0) {
    estimatedFee = baseFee;
  } else {
    const tokens = estimatedTokens ?? 0;
    const overage = Math.max(0, tokens - includedTokens);
    const uncappedCost = baseFee + overage * tokenRate;
    // Reject if uncapped cost exceeds max fee — prover would lose money
    if (uncappedCost > maxFee) {
      throw new EstimatedCostExceedsMaxError(taskPda, uncappedCost, maxFee);
    }
    estimatedFee = Math.min(uncappedCost, maxFee);
  }

  // Check escrow balance
  const escrowAccount = await getAccount(
    program.provider.connection,
    taskState.escrow
  );
  if (Number(escrowAccount.amount) < estimatedFee) {
    throw new InsufficientFundsError(taskPda);
  }

  return true;
}
