import { Program, AnchorProvider, Wallet } from "@coral-xyz/anchor";
import { Connection, Keypair, PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";

// Project root: resolve from compiled location (cli/dist/format.js → ../../)
const PROJECT_ROOT = path.resolve(__dirname, "../..");

export function getProjectRoot(): string {
  return PROJECT_ROOT;
}

function makeFetch(): typeof fetch | undefined {
  const proxy = process.env.HTTP_PROXY || process.env.HTTPS_PROXY || process.env.http_proxy || process.env.https_proxy;
  if (!proxy) return undefined;
  try {
    const { ProxyAgent } = require("undici");
    const dispatcher = new ProxyAgent(proxy);
    return async (url: any, opts: any) => {
      try {
        const { fetch: undiciFetch } = require("undici");
        return await undiciFetch(url, { ...opts, dispatcher });
      } catch {
        // Proxy unreachable, fall back to direct fetch
        return fetch(url, opts);
      }
    };
  } catch {
    return undefined;
  }
}

export function loadWallet(): Keypair {
  const walletPath = process.env.WALLET_PATH || "~/.config/solana/id.json";
  const expanded = walletPath.replace("~", process.env.HOME || "");
  const secret = JSON.parse(fs.readFileSync(expanded, "utf-8"));
  return Keypair.fromSecretKey(Uint8Array.from(secret));
}

export function loadProgram(): Program<any> {
  const wallet = loadWallet();
  const rpcUrl = process.env.RPC_URL || "https://api.devnet.solana.com";
  const fetchOverride = makeFetch();
  const connection = new Connection(rpcUrl, {
    commitment: "confirmed",
    ...(fetchOverride ? { fetch: fetchOverride } : {}),
  } as any);
  const provider = new AnchorProvider(connection, new Wallet(wallet), {
    commitment: "confirmed",
  });
  const idlPath = path.join(PROJECT_ROOT, "target/idl/nexum.json");
  const idl = JSON.parse(fs.readFileSync(idlPath, "utf-8"));
  return new Program(idl, provider);
}

export function explorerTxUrl(sig: string): string {
  return `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
}

export function explorerAddressUrl(address: string): string {
  return `https://explorer.solana.com/address/${address}?cluster=devnet`;
}
