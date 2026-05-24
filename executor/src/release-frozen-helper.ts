import { Program } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { getAssociatedTokenAddress, TOKEN_PROGRAM_ID } from "@solana/spl-token";

const ASSOCIATED_TOKEN_PROGRAM_ID = new PublicKey(
  "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
);

/**
 * Release frozen funds for a task after the freeze window expires.
 * Permissionless — anyone can call.
 */
export async function releaseFrozen(
  program: Program<any>,
  taskPda: PublicKey,
  escrow: PublicKey,
  leaseProver: PublicKey,
  taskOwner: PublicKey
): Promise<string> {
  const caller = (program.provider as any).publicKey || (program.provider as any).wallet.publicKey;
  const usdcMint = new PublicKey(
    process.env.USDC_MINT || "DASZZgiGiyRQeDFtbNqjaCvve1Jmw79yV1Hwe9aySWiN"
  );

  // Derive prover reputation PDA
  const [proverReputation] = PublicKey.findProgramAddressSync(
    [Buffer.from("reputation"), leaseProver.toBuffer()],
    program.programId
  );

  // Get prover's USDC token account
  const proverTokenAccount = await getAssociatedTokenAddress(
    usdcMint,
    leaseProver,
    false,
    TOKEN_PROGRAM_ID,
    ASSOCIATED_TOKEN_PROGRAM_ID
  );

  const txSig = await (program.methods as any)
    .releaseFrozen()
    .accounts({
      caller,
      taskState: taskPda,
      escrow,
      proverTokenAccount,
      proverReputation,
      usdcMint,
      tokenProgram: TOKEN_PROGRAM_ID,
    })
    .rpc();

  return txSig;
}
