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

async function discoverSeeds(program: Program<any>, wallet: anchor.Wallet): Promise<DiscoveredTask[]> {
  const accounts = await (program.account as any).taskState.all([
    {
      memcmp: {
        offset: 8, // skip discriminator
        bytes: wallet.publicKey.toBase58(),
      },
    },
  ]);

  const tasks: DiscoveredTask[] = [];

  for (const acc of accounts) {
    const status = Object.keys(acc.account.status)[0];
    const seed = Buffer.from(acc.account.userSeed).toString("utf-8").replace(/\0+$/, "");
    const leaseProver = acc.account.leaseProver as PublicKey;

    // Determine V1 vs V2: V2 tasks have a non-default leaseProver
    const isV2 = !leaseProver.equals(PublicKey.default);

    if (isV2) {
      // V2 tasks: only run if we hold the lease, skip Bidding/ReBidding
      if (status === "bidding" || status === "reBidding") continue;
      if (!leaseProver.equals(wallet.publicKey)) continue;
      tasks.push({ seed, version: "v2", owner: acc.account.owner });
    } else {
      // V1 tasks: only run if active
      if (status !== "active") continue;
      tasks.push({ seed, version: "v1", owner: acc.account.owner });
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
    const tasks = await discoverSeeds(program, wallet);
    if (tasks.length === 0) {
      console.log("No active tasks found for this wallet.");
      process.exit(0);
    }

    const v1Tasks = tasks.filter(t => t.version === "v1");
    const v2Tasks = tasks.filter(t => t.version === "v2");

    if (v1Tasks.length > 0) {
      console.log(`V1 tasks (${v1Tasks.length}): ${v1Tasks.map(t => t.seed).join(", ")}`);
    }
    if (v2Tasks.length > 0) {
      console.log(`V2 tasks (${v2Tasks.length}): ${v2Tasks.map(t => t.seed).join(", ")}`);
    }

    const executors: Promise<void>[] = [];

    for (const task of v1Tasks) {
      const executor = new AgentExecutor(program, wallet, task.seed);
      executors.push(executor.start());
    }

    for (const task of v2Tasks) {
      const executor = new AgentExecutorV2(program, wallet, task.seed, task.owner);
      executors.push(executor.start());
    }

    await Promise.all(executors);
    console.log(`Executor running ${tasks.length} task(s) (V1: ${v1Tasks.length}, V2: ${v2Tasks.length}). Press Ctrl+C to stop.`);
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
