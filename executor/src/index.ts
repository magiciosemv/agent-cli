import * as anchor from "@coral-xyz/anchor";
import { Program } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import * as dotenv from "dotenv";
import * as fs from "fs";
import { AgentExecutor } from "./executor";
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

Options:
  --all     Auto-discover all active tasks owned by this wallet
  --once    Run a task once and exit (debug mode, no chain write)
  --help    Show this help

Examples:
  npx ts-node src/index.ts demo-llm
  npx ts-node src/index.ts task-a task-b task-c
  npx ts-node src/index.ts --all
  npx ts-node src/index.ts --once demo-llm
`);
}

async function discoverSeeds(program: Program<any>, wallet: anchor.Wallet): Promise<string[]> {
  const accounts = await (program.account as any).taskState.all([
    {
      memcmp: {
        offset: 8, // skip discriminator
        bytes: wallet.publicKey.toBase58(),
      },
    },
  ]);

  return accounts
    .filter((acc: any) => {
      const status = Object.keys(acc.account.status)[0];
      return status === "active";
    })
    .map((acc: any) => {
      const seed = Buffer.from(acc.account.userSeed).toString("utf-8").replace(/\0+$/, "");
      return seed;
    });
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
  let seeds: string[];
  if (args.includes("--all")) {
    console.log("Discovering active tasks on-chain...");
    seeds = await discoverSeeds(program, wallet);
    if (seeds.length === 0) {
      console.log("No active tasks found for this wallet.");
      process.exit(0);
    }
    console.log(`Found ${seeds.length} active task(s): ${seeds.join(", ")}`);
  } else {
    seeds = args.filter((a) => !a.startsWith("--"));
  }

  // Start an executor for each task seed
  const executors = seeds.map((seed) => {
    const executor = new AgentExecutor(program, wallet, seed);
    return executor.start();
  });

  await Promise.all(executors);

  console.log(`Executor running ${seeds.length} task(s). Press Ctrl+C to stop.`);
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
