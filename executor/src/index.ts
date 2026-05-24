import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import * as dotenv from "dotenv";
import * as fs from "fs";
import { AgentExecutor } from "./executor";
import { AgentExecutorV2 } from "./executor-v2";
import { InsufficientFundsError, TaskNotActiveError, EstimatedCostExceedsMaxError } from "./guard";
import { proxyFetch } from "./proxy-fetch";

dotenv.config();

function usage() {
  console.log(`
Nexum Agent Executor

Usage:
  npx ts-node src/index.ts <seed1> [seed2] [seed3] ...
  npx ts-node src/index.ts --all
  npx ts-node src/index.ts --once <seed>
  npx ts-node src/index.ts --v2 --seed <seed> [--owner <pubkey>]

Options:
  --all              Auto-discover all active tasks owned by this wallet
  --once             Run a task once and exit (debug mode, no chain write)
  --v2               Use V2 executor (exclusive lease mode)
  --seed <seed>      Task seed (required with --v2)
  --owner <pubkey>   Task owner public key (if different from wallet, V2 only)
  --help             Show this help

Examples:
  npx ts-node src/index.ts demo-llm
  npx ts-node src/index.ts task-a task-b task-c
  npx ts-node src/index.ts --all
  npx ts-node src/index.ts --once demo-llm
  npx ts-node src/index.ts --v2 --seed my-task
  npx ts-node src/index.ts --v2 --seed my-task --owner <owner-pubkey>
`);
}

interface DiscoveredTask {
  seed: string;
  version: "v1" | "v2";
  owner: PublicKey;
}

const FREEZE_WINDOW_SECONDS = 3600;

/**
 * Auto-release frozen funds for tasks where freeze window has expired.
 * Scans all tasks with frozen_amount > 0.
 */
async function autoReleaseFrozen(program: Program<any>, wallet: anchor.Wallet): Promise<void> {
  try {
    const allTasks = await (program.account as any).taskState.all();
    if (!allTasks || !Array.isArray(allTasks)) return;

    const now = Math.floor(Date.now() / 1000);

    for (const acc of allTasks) {
      try {
        const task = acc?.account;
        if (!task) continue;
        const frozen = task.frozenAmount?.toNumber?.() ?? 0;
        if (frozen <= 0) continue;

        const lastExecuted = task.lastExecutedAt?.toNumber?.() ?? 0;
        if (now < lastExecuted + FREEZE_WINDOW_SECONDS) continue;

        const leaseProver = task.leaseProver;
        if (!leaseProver || leaseProver.equals(PublicKey.default)) continue;

        const seed = Buffer.from(task.userSeed).toString("utf-8").replace(/\0+$/, "");

        try {
          const { releaseFrozen } = await import("./release-frozen-helper");
          await releaseFrozen(program, acc.publicKey, task.escrow, leaseProver, task.owner);
          console.log(`[auto-release] Released ${frozen / 1e6} USDC for task "${seed}"`);
        } catch (err: any) {
          console.error(`[auto-release] Failed for "${seed}": ${err.message}`);
        }
      } catch (err: any) {
        // Skip individual task errors
      }
    }
  } catch (err: any) {
    console.error(`[auto-release] Scan failed: ${err.message}`);
  }
}

/**
 * Auto-confirm tasks where this wallet is the assigned prover but hasn't confirmed yet.
 */
async function autoConfirmTasks(program: Program<any>, wallet: anchor.Wallet): Promise<void> {
  try {
    const allTasks = await (program.account as any).taskState.all();
    if (!allTasks || !Array.isArray(allTasks)) return;

    for (const acc of allTasks) {
      try {
        const task = acc?.account;
        if (!task) continue;

        const leaseProver = task.leaseProver;
        if (!leaseProver || !leaseProver.equals(wallet.publicKey)) continue;

        const proverConfirmed = task.proverConfirmed ?? false;
        if (proverConfirmed) continue;

        const status = Object.keys(task.status)[0];
        if (status !== "active") continue;

        const seed = Buffer.from(task.userSeed).toString("utf-8").replace(/\0+$/, "");

        await (program.methods as any)
          .confirmTask()
          .accounts({
            prover: wallet.publicKey,
            taskState: acc.publicKey,
          })
          .rpc();
        console.log(`[auto-confirm] Confirmed task "${seed}"`);
      } catch (err: any) {
        // Skip individual task errors
      }
    }
  } catch (err: any) {
    console.error(`[auto-confirm] Scan failed: ${err.message}`);
  }
}

async function discoverSeeds(program: Program<any>, wallet: anchor.Wallet): Promise<DiscoveredTask[]> {
  // Fetch all tasks (no memcmp filter - we filter client-side)
  const accounts = await (program.account as any).taskState.all();

  const tasks: DiscoveredTask[] = [];

  for (const acc of accounts) {
    const status = Object.keys(acc.account.status)[0];
    const seed = Buffer.from(acc.account.userSeed).toString("utf-8").replace(/\0+$/, "");
    const leaseProver = acc.account.leaseProver as PublicKey;
    const owner = acc.account.owner as PublicKey;

    // V2 tasks: run if we hold the lease and status is Active
    const isV2 = !leaseProver.equals(PublicKey.default);
    if (isV2) {
      if (status !== "active") continue;
      if (!leaseProver.equals(wallet.publicKey)) continue;
      tasks.push({ seed, version: "v2", owner });
    } else {
      // V1 tasks: run if we are the owner and status is Active
      if (status !== "active") continue;
      if (!owner.equals(wallet.publicKey)) continue;
      tasks.push({ seed, version: "v1", owner });
    }
  }

  return tasks;
}

async function main() {
  const args = process.argv.slice(2);

  if (args.includes("--help") || args.length === 0) {
    usage();
    process.exit(0);
  }

  console.log("Nexum Agent Executor starting...");

  // Load wallet
  const walletPath = process.env.WALLET_PATH || "~/.config/solana/id.json";
  const resolvedPath = walletPath.replace("~", process.env.HOME || "");
  const walletKeypair = anchor.web3.Keypair.fromSecretKey(
    Uint8Array.from(JSON.parse(fs.readFileSync(resolvedPath, "utf-8")))
  );
  const wallet = new anchor.Wallet(walletKeypair);

  // Connect to cluster (with proxy-aware fetch)
  const rpcUrl = process.env.RPC_URL || "https://api.devnet.solana.com";
  const connection = new anchor.web3.Connection(rpcUrl, {
    commitment: "confirmed",
    fetch: proxyFetch,
  } as any);
  const provider = new anchor.AnchorProvider(connection, wallet, {
    commitment: "confirmed",
  });
  anchor.setProvider(provider);

  // Load program
  const programId = new PublicKey(
    process.env.PROGRAM_ID || "2b8CqXPNDLxNeCgypJ3G2fbNgSua4VLGGkgtKjXCc2o5"
  );
  const idlPath = process.env.IDL_PATH || "./idl/nexum.json";
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf-8"));
  const program = new Program(idl, provider) as Program<any>;

  // --v2 mode: V2 executor with exclusive lease
  if (args.includes("--v2")) {
    const seedIdx = args.indexOf("--seed");
    const seed = seedIdx >= 0 ? args[seedIdx + 1] : args.find((a) => !a.startsWith("--"));
    if (!seed) {
      console.error("Error: --v2 requires --seed <seed>");
      process.exit(1);
    }
    const ownerIdx = args.indexOf("--owner");
    const taskOwner = ownerIdx >= 0 ? new PublicKey(args[ownerIdx + 1]) : undefined;

    console.log(`Starting V2 executor for task: ${seed}`);
    const executor = new AgentExecutorV2(program, wallet, seed, taskOwner);
    if (args.includes("--once")) {
      try {
        await executor.runOnce();
      } catch (err: any) {
        console.error(`[V2:${seed}] Failed: ${err.message}`);
        process.exit(1);
      }
    } else {
      await executor.start();
    }
    return;
  }

  // --once mode: run a single task once and exit (debug, no chain write)
  if (args.includes("--once")) {
    const seed = args.find((a) => !a.startsWith("--"));
    if (!seed) {
      console.error("Error: --once requires a seed argument");
      process.exit(1);
    }
    const executor = new AgentExecutor(program, wallet, seed);
    try {
      await executor.runOnce();
    } catch (err: any) {
      if (err instanceof InsufficientFundsError) {
        console.error(`[${seed}] Skipped: insufficient escrow balance`);
      } else if (err instanceof TaskNotActiveError) {
        console.error(`[${seed}] Skipped: task is not active`);
      } else if (err instanceof EstimatedCostExceedsMaxError) {
        console.error(`[${seed}] Skipped: ${err.message}`);
      } else {
        console.error(`[${seed}] Failed: ${err.message}`);
      }
      process.exit(1);
    }
    return;
  }

  // Resolve seeds: --all or explicit args
  if (args.includes("--all")) {
    console.log("Discovering active tasks on-chain...");

    // Auto-confirm any unconfirmed tasks assigned to us
    await autoConfirmTasks(program, wallet);

    // Auto-release frozen funds for expired freeze windows
    await autoReleaseFrozen(program, wallet);

    let tasks = await discoverSeeds(program, wallet);

    const activeSeeds = new Set<string>();
    const startTask = async (task: DiscoveredTask) => {
      if (activeSeeds.has(task.seed)) return;
      activeSeeds.add(task.seed);
      console.log(`[executor] Starting task: ${task.seed} (${task.version})`);
      const executor = task.version === "v1"
        ? new AgentExecutor(program, wallet, task.seed)
        : new AgentExecutorV2(program, wallet, task.seed, task.owner);
      executor.start().catch(err => {
        console.error(`[${task.seed}] Executor error: ${err.message}`);
      });
    };

    // Background scan: auto-confirm, auto-release, then re-discover tasks
    const backgroundScan = async () => {
      await autoConfirmTasks(program, wallet);
      await autoReleaseFrozen(program, wallet);

      // Re-scan for newly confirmed tasks
      try {
        const newTasks = await discoverSeeds(program, wallet);
        for (const task of newTasks) {
          await startTask(task);
        }
      } catch (err: any) {
        console.error(`[rescan] Discovery failed: ${err.message}`);
      }
    };

    if (tasks.length === 0) {
      console.log("No active tasks found for this wallet.");
      console.log("Running background scan (auto-confirm + auto-release + rescan) every 30s...");
      await backgroundScan(); // run once immediately
      setInterval(backgroundScan, 30_000);
      return;
    }

    const v1Tasks = tasks.filter(t => t.version === "v1");
    const v2Tasks = tasks.filter(t => t.version === "v2");

    if (v1Tasks.length > 0) {
      console.log(`V1 tasks (${v1Tasks.length}): ${v1Tasks.map(t => t.seed).join(", ")}`);
    }
    if (v2Tasks.length > 0) {
      console.log(`V2 tasks (${v2Tasks.length}): ${v2Tasks.map(t => t.seed).join(", ")}`);
    }

    // Start all discovered tasks
    for (const task of tasks) {
      await startTask(task);
    }

    // Background scan for new tasks every 30s
    setInterval(backgroundScan, 30_000);

    // Keep process alive
    console.log(`Executor running ${tasks.length} task(s). Background scan every 30s. Press Ctrl+C to stop.`);
    await new Promise(() => {}); // block forever
  } else {
    const seeds = args.filter((a) => !a.startsWith("--"));

    const executors = seeds.map((seed) => {
      const executor = new AgentExecutor(program, wallet, seed);
      return executor.start();
    });

    await Promise.all(executors);
    console.log(`Executor running ${seeds.length} task(s). Press Ctrl+C to stop.`);
  }
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
