import { Program, AnchorProvider, BN } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import {
  getAssociatedTokenAddress,
  TOKEN_PROGRAM_ID,
} from "@solana/spl-token";

// ---------------------------------------------------------------------------
// PDA Derivation
// ---------------------------------------------------------------------------

/**
 * Derive the ProverProfile PDA.
 *
 * Seeds: ["prover", wallet]
 */
export function deriveProverProfilePda(
  wallet: PublicKey,
  programId: PublicKey
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("prover"), wallet.toBuffer()],
    programId
  );
}

/**
 * Derive the ProverReputation PDA.
 *
 * Seeds: ["reputation", wallet]
 */
export function deriveProverReputationPda(
  wallet: PublicKey,
  programId: PublicKey
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("reputation"), wallet.toBuffer()],
    programId
  );
}

/**
 * Derive the StakingVaultInfo PDA.
 *
 * Seeds: ["staking-vault-info"]
 */
export function deriveStakingVaultInfoPda(
  programId: PublicKey
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("staking-vault-info")],
    programId
  );
}

/**
 * Derive the StakingVault PDA.
 *
 * Seeds: ["staking-vault"]
 */
export function deriveStakingVaultPda(
  programId: PublicKey
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("staking-vault")],
    programId
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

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
// Operation Functions
// ---------------------------------------------------------------------------

/**
 * Initialize the global staking vault.
 *
 * Creates the StakingVault PDA and its associated USDC token account.
 * Only needs to be called once per program deployment.
 */
export async function initStakingVault(
  program: Program<any>,
  authority: PublicKey,
  usdcMint?: PublicKey
): Promise<string> {
  const mint = usdcMint ?? getUsdcMint();

  const [stakingVault] = deriveStakingVaultPda(program.programId);
  const [stakingVaultInfo] = deriveStakingVaultInfoPda(program.programId);

  const txSig = await (program.methods as any)
    .initStakingVault()
    .accounts({
      authority,
      stakingVaultInfo,
      stakingVault,
      usdcMint: mint,
      systemProgram: SystemProgram.programId,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

/**
 * Register the connected wallet as a prover.
 *
 * Creates a ProverProfile and ProverReputation PDA for the caller.
 */
export async function registerProver(
  program: Program<any>
): Promise<string> {
  const wallet = getOwner(program);

  const [proverProfile] = deriveProverProfilePda(wallet, program.programId);
  const [proverReputation] = deriveProverReputationPda(
    wallet,
    program.programId
  );

  const txSig = await (program.methods as any)
    .registerProver()
    .accounts({
      wallet,
      proverProfile,
      proverReputation,
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  return txSig;
}

/**
 * Deposit USDC into the staking vault on behalf of the connected wallet.
 *
 * @param amount - Amount in USDC base units (6 decimals).
 */
export async function depositStake(
  program: Program<any>,
  amount: number
): Promise<string> {
  const wallet = getOwner(program);
  const usdcMint = getUsdcMint();

  const [proverProfile] = deriveProverProfilePda(wallet, program.programId);
  const [stakingVault] = deriveStakingVaultPda(program.programId);
  const [stakingVaultInfo] = deriveStakingVaultInfoPda(program.programId);

  const walletTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    wallet,
    false,
    TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .depositStake(new BN(amount))
    .accounts({
      wallet,
      proverProfile,
      stakingVaultInfo,
      stakingVault,
      walletTokenAccount,
      usdcMint,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

/**
 * Withdraw USDC from the staking vault back to the connected wallet.
 *
 * @param amount - Amount in USDC base units (6 decimals).
 */
export async function withdrawStake(
  program: Program<any>,
  amount: number
): Promise<string> {
  const wallet = getOwner(program);
  const usdcMint = getUsdcMint();

  const [proverProfile] = deriveProverProfilePda(wallet, program.programId);
  const [stakingVault] = deriveStakingVaultPda(program.programId);
  const [stakingVaultInfo] = deriveStakingVaultInfoPda(program.programId);

  const walletTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    wallet,
    false,
    TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .withdrawStake(new BN(amount))
    .accounts({
      wallet,
      proverProfile,
      stakingVaultInfo,
      stakingVault,
      walletTokenAccount,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}

// ---------------------------------------------------------------------------
// Query Interfaces
// ---------------------------------------------------------------------------

export interface ProverProfileInfo {
  pda: string;
  wallet: string;
  stakeAmount: number;
  lockedAmount: number;
  registeredAt: number;
  isActive: boolean;
}

export interface ProverReputationInfo {
  pda: string;
  prover: string;
  score: number;
  totalExecutions: number;
  successfulExecutions: number;
  challengeCount: number;
  challengeLost: number;
  timeoutCount: number;
  abandonCount: number;
  lastUpdatedAt: number;
}

// ---------------------------------------------------------------------------
// Query Functions
// ---------------------------------------------------------------------------

/**
 * Fetch the ProverProfile for a given wallet.
 */
export async function getProverProfile(
  program: Program<any>,
  wallet: PublicKey
): Promise<ProverProfileInfo> {
  const [profilePda] = deriveProverProfilePda(wallet, program.programId);

  const profile = await (program.account as any).proverProfile.fetch(
    profilePda
  );

  return {
    pda: profilePda.toBase58(),
    wallet: profile.wallet.toBase58(),
    stakeAmount: profile.stakeAmount.toNumber(),
    lockedAmount: profile.lockedAmount.toNumber(),
    registeredAt: profile.registeredAt.toNumber(),
    isActive: profile.isActive,
  };
}

/**
 * Fetch the ProverReputation for a given wallet.
 */
export async function getProverReputation(
  program: Program<any>,
  wallet: PublicKey
): Promise<ProverReputationInfo> {
  const [reputationPda] = deriveProverReputationPda(
    wallet,
    program.programId
  );

  const reputation = await (
    program.account as any
  ).proverReputation.fetch(reputationPda);

  return {
    pda: reputationPda.toBase58(),
    prover: reputation.prover.toBase58(),
    score: reputation.score.toNumber(),
    totalExecutions: reputation.totalExecutions.toNumber(),
    successfulExecutions: reputation.successfulExecutions.toNumber(),
    challengeCount: reputation.challengeCount.toNumber(),
    challengeLost: reputation.challengeLost.toNumber(),
    timeoutCount: reputation.timeoutCount.toNumber(),
    abandonCount: reputation.abandonCount.toNumber(),
    lastUpdatedAt: reputation.lastUpdatedAt.toNumber(),
  };
}
