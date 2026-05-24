import { Program } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import { deriveTaskPda, deriveBidPda } from "./pda";

function getOwner(program: Program<any>): PublicKey {
  return (program.provider as any).publicKey || (program.provider as any).wallet.publicKey;
}

export interface BidInfo {
  pda: string;
  prover: string;
  taskState: string;
  createdAt: number;
}

/**
 * Place a bid on a task in Bidding/ReBidding state.
 * Creates a Bid PDA on-chain.
 */
export async function placeBid(
  program: Program<any>,
  taskOwner: PublicKey,
  seed: string
): Promise<string> {
  const prover = getOwner(program);
  const [taskPda] = deriveTaskPda(taskOwner, seed, program.programId);
  const [bidPda] = deriveBidPda(taskPda, prover, program.programId);

  const txSig = await (program.methods as any)
    .placeBid()
    .accounts({
      prover,
      taskState: taskPda,
      bid: bidPda,
      proverProfile: PublicKey.findProgramAddressSync(
        [Buffer.from("prover"), prover.toBuffer()],
        program.programId
      )[0],
      systemProgram: SystemProgram.programId,
    })
    .rpc();

  return txSig;
}

/**
 * Get all bids for a task.
 * Scans on-chain Bid PDAs filtered by task_state.
 */
export async function getTaskBids(
  program: Program<any>,
  taskOwner: PublicKey,
  seed: string
): Promise<BidInfo[]> {
  const [taskPda] = deriveTaskPda(taskOwner, seed, program.programId);

  // Fetch all Bid accounts
  const accounts = await (program.account as any).bid.all([
    {
      memcmp: {
        offset: 8, // after discriminator
        bytes: taskPda.toBase58(),
      },
    },
  ]);

  return accounts.map((acc: any) => ({
    pda: acc.publicKey.toBase58(),
    prover: acc.account.prover.toBase58(),
    taskState: acc.account.taskState.toBase58(),
    createdAt: acc.account.createdAt.toNumber(),
  }));
}
