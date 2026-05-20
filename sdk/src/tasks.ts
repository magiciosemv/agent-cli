import { Program, AnchorProvider, BN } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import {
  getAssociatedTokenAddress,
  getAccount,
} from "@solana/spl-token";
import { deriveTaskPda, encodeUserSeed } from "./pda";

export interface CreateTaskParams {
  seed: string;
  taskType: "llmAnalysis" | "httpFetch";
  schedule: string;
  taskHash: Buffer;
  prover?: PublicKey;
  baseFee: number;
  includedTokens: number;
  tokenRate: number;
  maxFeePerExecution: number;
  maxExecutions: number;
  initialDeposit: number;
}

const TOKEN_PROGRAM_ID = new PublicKey(
  "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
);
const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);

function getOwner(program: Program<any>): PublicKey {
  return (program.provider as AnchorProvider).wallet.publicKey;
}

function getUsdcMint(): PublicKey {
  const mint = process.env.USDC_MINT;
  if (!mint) {
    throw new Error("USDC_MINT environment variable is not set");
  }
  return new PublicKey(mint);
}

/**
 * Create a new task on-chain.
 *
 * Derives the TaskState PDA and its escrow ATA, then calls
 * `program.methods.createTask(...)` with all required accounts.
 */
export async function createTask(
  program: Program<any>,
  params: CreateTaskParams
): Promise<string> {
  const owner = getOwner(program);
  const usdcMint = getUsdcMint();

  const [taskPda] = deriveTaskPda(owner, params.seed, program.programId);
  const escrowAta = await getAssociatedTokenAddress(
    usdcMint,
    taskPda,
    true, // allowOwnerOffCurve — the owner is a PDA
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const ownerTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    owner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const taskTypeArg =
    params.taskType === "llmAnalysis"
      ? { llmAnalysis: {} }
      : { httpFetch: {} };

  const txSig = await (program.methods as any)
    .createTask(
      Array.from(encodeUserSeed(params.seed)),
      taskTypeArg,
      params.schedule,
      Array.from(params.taskHash),
      params.prover ?? owner,
      new BN(params.baseFee),
      new BN(params.includedTokens),
      new BN(params.tokenRate),
      new BN(params.maxFeePerExecution),
      new BN(params.maxExecutions),
      new BN(params.initialDeposit)
    )
    .accounts({
      owner,
      taskState: taskPda,
      escrow: escrowAta,
      ownerTokenAccount,
      usdcMint,
      rent: SYSVAR_RENT_PUBKEY,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
      associatedTokenProgram: ASSOCIATED_TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

/**
 * Top up an existing task's escrow balance.
 *
 * Fetches the on-chain TaskState to obtain the escrow address, derives the
 * owner's USDC ATA, then calls `program.methods.topUp(amount)`.
 */
export async function topUp(
  program: Program<any>,
  seed: string,
  amount: number
): Promise<string> {
  const owner = getOwner(program);
  const [taskPda] = deriveTaskPda(owner, seed, program.programId);

  const taskState = await (program.account as any).taskState.fetch(taskPda);

  const escrowInfo = await getAccount(
    program.provider.connection,
    taskState.escrow,
    undefined,
    TOKEN_PROGRAM_ID
  );
  const mint = escrowInfo.mint;

  const ownerTokenAccount = await getAssociatedTokenAddress(
    mint,
    owner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .topUp(new BN(amount))
    .accounts({
      owner,
      taskState: taskPda,
      escrow: taskState.escrow,
      ownerTokenAccount,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

/**
 * Set the status of an existing task (active or paused).
 *
 * Calls `program.methods.setStatus(...)` with the appropriate enum variant.
 */
export async function setStatus(
  program: Program<any>,
  seed: string,
  status: "active" | "paused"
): Promise<string> {
  const owner = getOwner(program);
  const [taskPda] = deriveTaskPda(owner, seed, program.programId);

  const statusArg = status === "active" ? { active: {} } : { paused: {} };

  const txSig = await (program.methods as any)
    .setStatus(statusArg)
    .accounts({
      owner,
      taskState: taskPda,
    })
    .rpc();

  return txSig;
}

/**
 * Cancel a task and refund the remaining escrow balance to the owner.
 *
 * Fetches the on-chain TaskState, derives the owner's USDC ATA from the
 * escrow mint, then calls `program.methods.cancelAndRefund()`.
 */
export async function cancelAndRefund(
  program: Program<any>,
  seed: string
): Promise<string> {
  const owner = getOwner(program);
  const [taskPda] = deriveTaskPda(owner, seed, program.programId);

  const taskState = await (program.account as any).taskState.fetch(taskPda);

  const escrowInfo = await getAccount(
    program.provider.connection,
    taskState.escrow,
    undefined,
    TOKEN_PROGRAM_ID
  );
  const mint = escrowInfo.mint;

  const ownerTokenAccount = await getAssociatedTokenAddress(
    mint,
    owner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .cancelAndRefund()
    .accounts({
      owner,
      taskState: taskPda,
      escrow: taskState.escrow,
      ownerTokenAccount,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}
