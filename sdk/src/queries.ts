import { Program, BorshAccountsCoder } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import { deriveTaskPda, deriveExecutionRecordPda } from "./pda";
import { getAccount } from "@solana/spl-token";

// New-format TaskState is 295 bytes; old (flat-fee) is 271 bytes.
// New-format ExecutionRecord is 433 bytes; old is 261 bytes.
// We filter by the new size so the borsh decoder never sees legacy layouts.
const TASK_STATE_NEW_SIZE = 295;
const EXECUTION_RECORD_NEW_SIZE = 433;

export interface TaskInfo {
  pda: string;
  owner: string;
  prover: string;
  seed: string;
  taskType: string;
  schedule: string;
  status: string;
  baseFee: number;
  includedTokens: number;
  tokenRate: number;
  maxFeePerExecution: number;
  maxExecutions: number;
  executionsDone: number;
  escrowBalance: number;
}

export interface ExecutionInfo {
  cycle: number;
  executedAt: number;
  resultHash: string;
  resultCid: string;
  prover: string;
  feePaid: number;
  tokensUsed: number;
  apiResponseHash: string;
  apiResponseCid: string;
}

/**
 * Fetch the on-chain TaskState for a given owner + seed, along with the
 * current USDC escrow balance.
 */
export async function getTaskState(
  program: Program<any>,
  owner: PublicKey,
  seed: string
): Promise<TaskInfo> {
  const [taskPda] = deriveTaskPda(owner, seed, program.programId);

  let taskState: any;
  try {
    taskState = await (program.account as any).taskState.fetch(taskPda);
  } catch {
    throw new Error(
      `Task "${seed}" exists but was created with an older program version and cannot be decoded. ` +
      `Please create a new task with a different seed.`
    );
  }

  // Decode the user_seed bytes (32-byte zero-padded UTF-8) back to a string.
  const seedBytes: number[] = taskState.userSeed;
  const trimmedSeed = Buffer.from(seedBytes).toString("utf-8").replace(/\0+$/, "");

  // Read the USDC escrow token account balance.
  const escrowAccount = await getAccount(
    program.provider.connection,
    taskState.escrow
  );

  return {
    pda: taskPda.toBase58(),
    owner: taskState.owner.toBase58(),
    prover: taskState.prover.toBase58(),
    seed: trimmedSeed,
    taskType: Object.keys(taskState.taskType)[0],
    schedule: taskState.schedule,
    status: Object.keys(taskState.status)[0],
    baseFee: taskState.baseFee.toNumber(),
    includedTokens: taskState.includedTokens.toNumber(),
    tokenRate: taskState.tokenRate.toNumber(),
    maxFeePerExecution: taskState.maxFeePerExecution.toNumber(),
    maxExecutions: taskState.maxExecutions.toNumber(),
    executionsDone: taskState.executionsDone.toNumber(),
    escrowBalance: Number(escrowAccount.amount),
  };
}

/**
 * Fetch the most recent execution records for a task, newest-first.
 *
 * @param limit - Maximum number of records to return (default 10).
 */
/**
 * Fetch all tasks owned by a given wallet, with escrow balances.
 *
 * Uses getProgramAccounts with a dataSize filter to skip old-format accounts
 * (271 bytes) that can't be decoded by the current IDL (295 bytes).
 */
export async function getAllTasks(
  program: Program<any>,
  owner: PublicKey
): Promise<TaskInfo[]> {
  // Filter: only new-format TaskState accounts (295 bytes) owned by our program,
  // with owner pubkey at offset 8 (after 8-byte discriminator).
  const rawAccounts = await program.provider.connection.getProgramAccounts(
    program.programId,
    {
      filters: [
        { dataSize: TASK_STATE_NEW_SIZE },
        { memcmp: { offset: 8, bytes: owner.toBase58() } },
      ],
    }
  );

  const coder = new BorshAccountsCoder(program.idl as any);
  const results: TaskInfo[] = [];

  for (const raw of rawAccounts) {
    let task: any;
    try {
      task = coder.decode("taskState", raw.account.data);
    } catch {
      continue; // skip accounts with incompatible layout
    }

    const seedBytes: number[] = task.userSeed;
    const trimmedSeed = Buffer.from(seedBytes).toString("utf-8").replace(/\0+$/, "");

    let escrowBalance = 0;
    try {
      const escrowAccount = await getAccount(
        program.provider.connection,
        task.escrow
      );
      escrowBalance = Number(escrowAccount.amount);
    } catch {
      // escrow account may not exist yet
    }

    results.push({
      pda: raw.pubkey.toBase58(),
      owner: task.owner.toBase58(),
      prover: task.prover.toBase58(),
      seed: trimmedSeed,
      taskType: Object.keys(task.taskType)[0],
      schedule: task.schedule,
      status: Object.keys(task.status)[0],
      baseFee: task.baseFee.toNumber(),
      includedTokens: task.includedTokens.toNumber(),
      tokenRate: task.tokenRate.toNumber(),
      maxFeePerExecution: task.maxFeePerExecution.toNumber(),
      maxExecutions: task.maxExecutions.toNumber(),
      executionsDone: task.executionsDone.toNumber(),
      escrowBalance,
    });
  }

  return results;
}

export async function getTaskHistory(
  program: Program<any>,
  owner: PublicKey,
  seed: string,
  limit: number = 10
): Promise<ExecutionInfo[]> {
  const [taskPda] = deriveTaskPda(owner, seed, program.programId);

  let taskState: any;
  try {
    taskState = await (program.account as any).taskState.fetch(taskPda);
  } catch {
    throw new Error(
      `Task "${seed}" exists but was created with an older program version and cannot be decoded. ` +
      `Please create a new task with a different seed.`
    );
  }
  const total: number = taskState.executionsDone.toNumber();

  const start = Math.max(0, total - limit);
  const results: ExecutionInfo[] = [];

  // Iterate newest-first (from the last cycle backwards).
  for (let cycle = total - 1; cycle >= start; cycle--) {
    const [execPda] = deriveExecutionRecordPda(
      taskPda,
      cycle,
      program.programId
    );

    let exec: any;
    try {
      exec = await (program.account as any).executionRecord.fetch(execPda);
    } catch {
      // Skip old-format execution records that can't be decoded.
      continue;
    }

    const hashHex = Buffer.from(exec.resultHash).toString("hex");

    const apiHashHex = Buffer.from(exec.apiResponseHash).toString("hex");

    results.push({
      cycle: exec.cycle.toNumber(),
      executedAt: exec.executedAt.toNumber(),
      resultHash: hashHex,
      resultCid: exec.resultCid,
      prover: exec.prover.toBase58(),
      feePaid: exec.feePaid.toNumber(),
      tokensUsed: exec.tokensUsed.toNumber(),
      apiResponseHash: apiHashHex,
      apiResponseCid: exec.apiResponseCid,
    });
  }

  return results;
}
