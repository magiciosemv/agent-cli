import { PublicKey } from "@solana/web3.js";

/**
 * Encode a human-readable seed string into a 32-byte buffer.
 * The UTF-8 bytes are placed first, then zero-padded on the right to fill 32 bytes.
 */
export function encodeUserSeed(seed: string): Buffer {
  const buf = Buffer.alloc(32, 0);
  const seedBytes = Buffer.from(seed, "utf-8");
  if (seedBytes.length > 32) {
    throw new Error(
      `Seed "${seed}" is ${seedBytes.length} bytes, exceeds maximum of 32`
    );
  }
  seedBytes.copy(buf, 0);
  return buf;
}

/**
 * Derive the TaskState PDA.
 *
 * Seeds: ["task", owner, encodeUserSeed(seed)]
 */
export function deriveTaskPda(
  owner: PublicKey,
  seed: string,
  programId: PublicKey
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("task"), owner.toBuffer(), encodeUserSeed(seed)],
    programId
  );
}

/**
 * Derive the ExecutionRecord PDA.
 *
 * Seeds: ["exec", taskPda, cycle (u64 LE)]
 */
export function deriveExecutionRecordPda(
  taskPda: PublicKey,
  cycle: number,
  programId: PublicKey
): [PublicKey, number] {
  const cycleBuf = Buffer.alloc(8);
  cycleBuf.writeBigUInt64LE(BigInt(cycle));

  return PublicKey.findProgramAddressSync(
    [Buffer.from("exec"), taskPda.toBuffer(), cycleBuf],
    programId
  );
}

/**
 * Derive the Bid PDA.
 *
 * Seeds: ["bid", taskPda, prover]
 */
export function deriveBidPda(
  taskPda: PublicKey,
  prover: PublicKey,
  programId: PublicKey
): [PublicKey, number] {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bid"), taskPda.toBuffer(), prover.toBuffer()],
    programId
  );
}
