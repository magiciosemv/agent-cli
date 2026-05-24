import { Program, AnchorProvider, BN } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram, SYSVAR_RENT_PUBKEY } from "@solana/web3.js";
import {
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { deriveTaskPda, deriveBidPda, encodeUserSeed } from "./pda";
import {
  deriveProverProfilePda,
  deriveProverReputationPda,
  deriveStakingVaultInfoPda,
  deriveStakingVaultPda,
} from "./prover";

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

// ---------------------------------------------------------------------------
// V2 Task Operations
// ---------------------------------------------------------------------------

export interface CreateTaskV2Params {
  seed: string;
  taskType: "llmAnalysis" | "httpFetch";
  schedule: string;
  taskHash: Buffer;
  baseFee: number;
  includedTokens: number;
  tokenRate: number;
  maxFeePerExecution: number;
  maxExecutions: number;
  initialDeposit: number;
  leaseCycles: number;
}

/**
 * Create a V2 task. If prover is PublicKey.default, enters Bidding state.
 */
export async function createTaskV2(
  program: Program<any>,
  params: CreateTaskV2Params
): Promise<string> {
  const owner = getOwner(program);
  const usdcMint = getUsdcMint();

  const [taskPda] = deriveTaskPda(owner, params.seed, program.programId);
  const escrowAta = await getAssociatedTokenAddress(
    usdcMint,
    taskPda,
    true,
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
    .createTaskV2(
      Array.from(encodeUserSeed(params.seed)),
      taskTypeArg,
      params.schedule,
      Array.from(params.taskHash),
      new BN(params.baseFee),
      new BN(params.includedTokens),
      new BN(params.tokenRate),
      new BN(params.maxFeePerExecution),
      new BN(params.maxExecutions),
      new BN(params.initialDeposit),
      new BN(params.leaseCycles)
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
 * Assign a task lease to a winning Prover (Bidding → Active).
 *
 * Only the task owner can call this. Prover must have a Bid PDA.
 */
export async function assignTaskLease(
  program: Program<any>,
  seed: string,
  prover: PublicKey
): Promise<string> {
  const owner = getOwner(program);
  const [taskPda] = deriveTaskPda(owner, seed, program.programId);
  const [bidPda] = deriveBidPda(taskPda, prover, program.programId);
  const [proverProfile] = deriveProverProfilePda(prover, program.programId);
  const [proverReputation] = deriveProverReputationPda(
    prover,
    program.programId
  );

  const txSig = await (program.methods as any)
    .assignTaskLease(prover)
    .accounts({
      owner,
      taskState: taskPda,
      bid: bidPda,
      proverProfile,
      proverReputation,
    })
    .rpc();

  return txSig;
}

/**
 * Record a V2 execution. Only the lease prover can call this.
 */
export async function recordExecutionV2(
  program: Program<any>,
  taskOwner: PublicKey,
  taskSeed: string,
  cycle: number,
  resultHash: Buffer,
  resultCid: string,
  tokensUsed: number,
  apiResponseHash: Buffer,
  apiResponseCid: string
): Promise<string> {
  const prover = getOwner(program);
  const [taskPda] = deriveTaskPda(taskOwner, taskSeed, program.programId);
  const taskState = await (program.account as any).taskState.fetch(taskPda);

  const [execRecord] = PublicKey.findProgramAddressSync(
    [
      Buffer.from("exec"),
      taskPda.toBuffer(),
      new BN(cycle).toArrayLike(Buffer, "le", 8),
    ],
    program.programId
  );

  const txSig = await (program.methods as any)
    .recordExecutionV2(
      new BN(cycle),
      Array.from(resultHash),
      resultCid,
      new BN(tokensUsed),
      Array.from(apiResponseHash),
      apiResponseCid
    )
    .accounts({
      prover,
      taskState: taskPda,
      executionRecord: execRecord,
      escrow: taskState.escrow,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  return txSig;
}

/**
 * Release frozen funds after freeze window (1 hour).
 * Permissionless — anyone can call.
 */
export async function releaseFrozen(
  program: Program<any>,
  taskOwner: PublicKey,
  taskSeed: string
): Promise<string> {
  const caller = getOwner(program);
  const usdcMint = getUsdcMint();
  const [taskPda] = deriveTaskPda(taskOwner, taskSeed, program.programId);
  const taskState = await (program.account as any).taskState.fetch(taskPda);

  const [proverReputation] = deriveProverReputationPda(
    taskState.leaseProver,
    program.programId
  );

  const proverTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    taskState.leaseProver,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .releaseFrozen()
    .accounts({
      caller,
      taskState: taskPda,
      escrow: taskState.escrow,
      proverTokenAccount,
      proverReputation,
      usdcMint,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

/**
 * Release frozen funds from a cancelled task back to the owner.
 * Permissionless — anyone can call after the freeze window expires.
 */
export async function releaseFrozenCancelled(
  program: Program<any>,
  taskOwner: PublicKey,
  taskSeed: string
): Promise<string> {
  const caller = getOwner(program);
  const usdcMint = getUsdcMint();
  const [taskPda] = deriveTaskPda(taskOwner, taskSeed, program.programId);
  const taskState = await (program.account as any).taskState.fetch(taskPda);

  const ownerTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    taskOwner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .releaseFrozenCancelled()
    .accounts({
      caller,
      taskState: taskPda,
      escrow: taskState.escrow,
      ownerTokenAccount,
      usdcMint,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

/**
 * Cancel a V2 task and refund escrow (minus frozen) to owner.
 */
export async function cancelTaskV2(
  program: Program<any>,
  seed: string
): Promise<string> {
  const owner = getOwner(program);
  const usdcMint = getUsdcMint();
  const [taskPda] = deriveTaskPda(owner, seed, program.programId);
  const taskState = await (program.account as any).taskState.fetch(taskPda);

  const ownerTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    owner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  // Only derive proverProfile if a lease is assigned
  const hasLease =
    taskState.leaseProver &&
    !taskState.leaseProver.equals(PublicKey.default);

  const accounts: any = {
    owner,
    taskState: taskPda,
    escrow: taskState.escrow,
    ownerTokenAccount,
    proverProfile: hasLease
      ? deriveProverProfilePda(taskState.leaseProver, program.programId)[0]
      : PublicKey.default,
    usdcMint,
    tokenProgram: TOKEN_PROGRAM_ID,
    systemProgram: SystemProgram.programId,
  };

  const txSig = await (program.methods as any)
    .cancelTaskV2()
    .accounts(accounts)
    .rpc();

  return txSig;
}

// ---------------------------------------------------------------------------
// Query Functions
// ---------------------------------------------------------------------------

/**
 * Fetch all tasks in Bidding status.
 */
export async function getBiddingTasks(
  program: Program<any>
): Promise<any[]> {
  const tasks = await (program.account as any).taskState.all([
    {
      memcmp: {
        offset: 8 + 32 + 32 + 32 + 1 + 4, // skip to schedule field
        bytes: "", // We can't easily filter by enum; fetch all and filter
      },
    },
  ]);

  // Filter for Bidding status (the status field offset depends on layout)
  // For simplicity, fetch all tasks and filter client-side
  const allTasks = await (program.account as any).taskState.all();
  return allTasks.filter(
    (t: any) =>
      t.account.status &&
      (t.account.status.bidding !== undefined ||
        t.account.status.reBidding !== undefined)
  );
}
