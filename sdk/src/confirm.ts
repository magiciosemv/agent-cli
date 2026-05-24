import { Program } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { deriveTaskPda } from "./pda";

function getOwner(program: Program<any>): PublicKey {
  return (program.provider as any).publicKey || (program.provider as any).wallet.publicKey;
}

/**
 * Confirm task assignment (prover acknowledges the task).
 * Sets prover_confirmed = true, starting the timeout clock.
 */
export async function confirmTask(
  program: Program<any>,
  taskOwner: PublicKey,
  seed: string
): Promise<string> {
  const prover = getOwner(program);
  const [taskPda] = deriveTaskPda(taskOwner, seed, program.programId);

  const txSig = await (program.methods as any)
    .confirmTask()
    .accounts({
      prover,
      taskState: taskPda,
    })
    .rpc();

  return txSig;
}
