import { Program } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { deriveTaskPda } from "./pda";
import { BN } from "@coral-xyz/anchor";

function getOwner(program: Program<any>): PublicKey {
  return (program.provider as any).publicKey || (program.provider as any).wallet.publicKey;
}

export interface UpdateTaskParams {
  seed: string;
  leaseCycles?: number;
}

/**
 * Update task parameters (owner only, Bidding/ReBidding only).
 * Currently supports updating lease_cycles.
 */
export async function updateTask(
  program: Program<any>,
  params: UpdateTaskParams
): Promise<string> {
  const owner = getOwner(program);
  const [taskPda] = deriveTaskPda(owner, params.seed, program.programId);

  const txSig = await (program.methods as any)
    .updateTask(
      params.leaseCycles !== undefined ? new BN(params.leaseCycles) : null
    )
    .accounts({
      owner,
      taskState: taskPda,
    })
    .rpc();

  return txSig;
}
