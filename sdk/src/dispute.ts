import { Program, AnchorProvider, BN } from "@coral-xyz/anchor";
import { Keypair, PublicKey, SystemProgram } from "@solana/web3.js";
import {
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";
import { deriveTaskPda, encodeUserSeed } from "./pda";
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
// PDA Derivation
// ---------------------------------------------------------------------------

/**
 * Derive the ArbiterConfig PDA.
 * Seeds: ["arbiter-config"]
 */
export function deriveArbiterConfigPda(
  programId: PublicKey
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("arbiter-config")],
    programId
  );
}

/**
 * Derive the Dispute PDA.
 * Seeds: ["dispute", task_pda, cycle_le_bytes]
 */
export function deriveDisputePda(
  taskPda: PublicKey,
  cycle: number | BN,
  programId: PublicKey
): [PublicKey, number] {
  const cycleBn = typeof cycle === "number" ? new BN(cycle) : cycle;
  const cycleBuf = cycleBn.toArrayLike(Buffer, "le", 8);
  return PublicKey.findProgramAddressSync(
    [Buffer.from("dispute"), taskPda.toBuffer(), cycleBuf],
    programId
  );
}

// ---------------------------------------------------------------------------
// Operation Functions
// ---------------------------------------------------------------------------

export interface InitArbiterConfigParams {
  arbiter0: PublicKey;
  arbiter1: PublicKey;
  arbiter2: PublicKey;
  threshold: number;
}

/**
 * Initialize the global arbiter configuration (one-time).
 */
export async function initArbiterConfig(
  program: Program<any>,
  params: InitArbiterConfigParams
): Promise<string> {
  const authority = getOwner(program);
  const [arbiterConfig] = deriveArbiterConfigPda(program.programId);

  const txSig = await (program.methods as any)
    .initArbiterConfig(params.arbiter0, params.arbiter1, params.arbiter2, params.threshold)
    .accounts({
      authority,
      arbiterConfig,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  return txSig;
}

export interface ChallengeExecutionParams {
  taskOwner: PublicKey;
  seed: string;
  cycle: number;
  evidenceHash: Buffer;
}

/**
 * Challenge an execution within the freeze window.
 * Requires a 10 USDC dispute bond.
 */
export async function challengeExecution(
  program: Program<any>,
  params: ChallengeExecutionParams
): Promise<string> {
  const challenger = getOwner(program);
  const usdcMint = getUsdcMint();

  const seedBuf = encodeUserSeed(params.seed);
  const [taskPda] = deriveTaskPda(params.taskOwner, params.seed, program.programId);
  const [disputePda] = deriveDisputePda(taskPda, params.cycle, program.programId);

  // Derive ExecutionRecord PDA: ["exec", task_pda, cycle_le_bytes]
  const cycleBuf = new BN(params.cycle).toArrayLike(Buffer, "le", 8);
  const [executionRecord] = PublicKey.findProgramAddressSync(
    [Buffer.from("exec"), taskPda.toBuffer(), cycleBuf],
    program.programId
  );

  const challengerTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    challenger,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  // Escrow ATA for the task
  const escrow = await getAssociatedTokenAddress(
    usdcMint,
    taskPda,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .challengeExecution(new BN(params.cycle), [...params.evidenceHash])
    .accounts({
      challenger,
      taskState: taskPda,
      executionRecord,
      dispute: disputePda,
      challengerTokenAccount,
      escrow,
      usdcMint,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

export interface ResolveDisputeParams {
  taskOwner: PublicKey;
  seed: string;
  cycle: number;
  proverGuilty: boolean;
  prover: PublicKey;
  challenger?: PublicKey;
  additionalArbiters?: Keypair[];
}

/**
 * Resolve a dispute (arbiter only).
 * If prover_guilty: per_task_stake slashed from Staking Vault, 75% challenger / 25% owner.
 * If prover_innocent: bond + frozen released to prover.
 */
export async function resolveDispute(
  program: Program<any>,
  params: ResolveDisputeParams
): Promise<string> {
  const arbiter = getOwner(program);
  const usdcMint = getUsdcMint();

  const [arbiterConfig] = deriveArbiterConfigPda(program.programId);
  const [taskPda] = deriveTaskPda(params.taskOwner, params.seed, program.programId);
  const [disputePda] = deriveDisputePda(taskPda, params.cycle, program.programId);
  const [proverProfile] = deriveProverProfilePda(params.prover, program.programId);
  const [proverReputation] = deriveProverReputationPda(params.prover, program.programId);
  const [stakingVaultInfo] = deriveStakingVaultInfoPda(program.programId);
  const [stakingVault] = deriveStakingVaultPda(program.programId);

  const escrow = await getAssociatedTokenAddress(
    usdcMint,
    taskPda,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const challengerKey = params.challenger ?? arbiter;
  const challengerTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    challengerKey,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const ownerTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    params.taskOwner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const proverTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    params.prover,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  // Build remaining_accounts for additional arbiter signers (2/3 multisig)
  const remainingAccounts = (params.additionalArbiters ?? []).map(kp => ({
    pubkey: kp.publicKey,
    isSigner: true,
    isWritable: false,
  }));

  const tx = await (program.methods as any)
    .resolveDispute(params.proverGuilty)
    .accounts({
      arbiter,
      arbiterConfig,
      dispute: disputePda,
      taskState: taskPda,
      escrow,
      stakingVaultInfo,
      stakingVault,
      proverProfile,
      proverReputation,
      challengerTokenAccount,
      ownerTokenAccount,
      proverTokenAccount,
      usdcMint,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .remainingAccounts(remainingAccounts)
    .transaction();

  // Sign with additional arbiters if present
  if (params.additionalArbiters && params.additionalArbiters.length > 0) {
    const provider = program.provider as AnchorProvider;
    for (const kp of params.additionalArbiters) {
      tx.partialSign(kp);
    }
    return await provider.sendAndConfirm(tx);
  }

  const provider = program.provider as AnchorProvider;
  return await provider.sendAndConfirm(tx);
}

export interface ClaimExecutionTimeoutParams {
  taskOwner: PublicKey;
  seed: string;
  prover: PublicKey;
}

/**
 * Claim execution timeout (permissionless).
 * PRD §4.2: timeout threshold is computed from schedule (interval × 3), hardcoded on-chain.
 * Transfers penalty (max_fee × 3) to owner, task → ReBidding.
 */
export async function claimExecutionTimeout(
  program: Program<any>,
  params: ClaimExecutionTimeoutParams
): Promise<string> {
  const caller = getOwner(program);
  const usdcMint = getUsdcMint();

  const [taskPda] = deriveTaskPda(params.taskOwner, params.seed, program.programId);
  const [proverProfile] = deriveProverProfilePda(params.prover, program.programId);
  const [proverReputation] = deriveProverReputationPda(params.prover, program.programId);
  const [stakingVaultInfo] = deriveStakingVaultInfoPda(program.programId);
  const [stakingVault] = deriveStakingVaultPda(program.programId);

  const escrow = await getAssociatedTokenAddress(
    usdcMint,
    taskPda,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const ownerTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    params.taskOwner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .claimExecutionTimeout()
    .accounts({
      caller,
      taskState: taskPda,
      escrow,
      ownerTokenAccount,
      stakingVaultInfo,
      stakingVault,
      proverProfile,
      proverReputation,
      usdcMint,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

export interface AbandonTaskParams {
  taskOwner: PublicKey;
  seed: string;
}

/**
 * Prover abandons a task after consecutive user failures (≥3).
 * Refunds frozen to owner, unlocks stake, no reputation penalty.
 */
export async function abandonTask(
  program: Program<any>,
  params: AbandonTaskParams
): Promise<string> {
  const prover = getOwner(program);
  const usdcMint = getUsdcMint();

  const [taskPda] = deriveTaskPda(params.taskOwner, params.seed, program.programId);
  const [proverProfile] = deriveProverProfilePda(prover, program.programId);
  const [proverReputation] = deriveProverReputationPda(prover, program.programId);

  const escrow = await getAssociatedTokenAddress(
    usdcMint,
    taskPda,
    true,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const ownerTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    params.taskOwner,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .abandonTask()
    .accounts({
      prover,
      taskState: taskPda,
      escrow,
      ownerTokenAccount,
      proverProfile,
      proverReputation,
      usdcMint,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

// ---------------------------------------------------------------------------
// Query Interfaces
// ---------------------------------------------------------------------------

export interface DisputeInfo {
  pda: string;
  executionRecord: string;
  challenger: string;
  prover: string;
  taskState: string;
  cycle: number;
  disputeBond: number;
  evidenceHash: string;
  resolved: boolean;
  createdAt: number;
}

export interface ArbiterConfigInfo {
  pda: string;
  arbiters: string[];
  threshold: number;
}

// ---------------------------------------------------------------------------
// Query Functions
// ---------------------------------------------------------------------------

/**
 * Fetch a Dispute by its PDA.
 */
export async function getDispute(
  program: Program<any>,
  taskPda: PublicKey,
  cycle: number
): Promise<DisputeInfo> {
  const [disputePda] = deriveDisputePda(taskPda, cycle, program.programId);

  const dispute = await (program.account as any).dispute.fetch(disputePda);

  return {
    pda: disputePda.toBase58(),
    executionRecord: dispute.executionRecord.toBase58(),
    challenger: dispute.challenger.toBase58(),
    prover: dispute.prover.toBase58(),
    taskState: dispute.taskState.toBase58(),
    cycle: dispute.cycle.toNumber(),
    disputeBond: dispute.disputeBond.toNumber(),
    evidenceHash: Buffer.from(dispute.evidenceHash).toString("hex"),
    resolved: dispute.resolved,
    createdAt: dispute.createdAt.toNumber(),
  };
}

/**
 * Fetch the global ArbiterConfig.
 */
export async function getArbiterConfig(
  program: Program<any>
): Promise<ArbiterConfigInfo> {
  const [configPda] = deriveArbiterConfigPda(program.programId);

  const config = await (program.account as any).arbiterConfig.fetch(configPda);

  return {
    pda: configPda.toBase58(),
    arbiters: config.arbiters.map((a: PublicKey) => a.toBase58()),
    threshold: config.threshold,
  };
}
