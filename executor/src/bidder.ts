import { Program, AnchorProvider, Wallet } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import * as nacl from "tweetnacl";

/**
 * TaskBidder — monitors chain for Bidding tasks and submits quotes via WebSocket Relay.
 *
 * Flow:
 * 1. Poll chain for tasks in Bidding/ReBidding state
 * 2. For each task: read config, estimate API cost, calculate quote
 * 3. Sign quote (taskSeed + fee + timestamp) with wallet keypair
 * 4. Submit quote to WebSocket Relay
 * 5. Repeat on interval (default 60s)
 */

interface BidderConfig {
  /** WebSocket Relay URL (e.g. ws://localhost:8080/quotes) */
  relayUrl: string;
  /** Polling interval in ms (default 60000) */
  pollIntervalMs?: number;
  /** Fee markup multiplier over estimated cost (default 1.5 = 50% margin) */
  markup?: number;
  /** Minimum fee in micro-USDC (default 1000 = 0.001 USDC) */
  minFee?: number;
}

interface TaskBid {
  taskSeed: string;
  owner: PublicKey;
  maxFeePerExecution: number;
  schedule: string;
}

export class TaskBidder {
  private program: Program<any>;
  private wallet: Wallet;
  private config: Required<BidderConfig>;
  private ws: WebSocket | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private isRunning = false;

  constructor(program: Program<any>, wallet: Wallet, config: BidderConfig) {
    this.program = program;
    this.wallet = wallet;
    this.config = {
      relayUrl: config.relayUrl,
      pollIntervalMs: config.pollIntervalMs ?? 60_000,
      markup: config.markup ?? 1.5,
      minFee: config.minFee ?? 1000, // 0.001 USDC
    };
  }

  async start(): Promise<void> {
    if (this.isRunning) return;
    this.isRunning = true;

    console.log(`[Bidder] Starting for wallet: ${this.wallet.publicKey.toBase58()}`);
    console.log(`[Bidder] Relay: ${this.config.relayUrl}`);
    console.log(`[Bidder] Poll interval: ${this.config.pollIntervalMs / 1000}s`);

    this.connectRelay();

    // Initial poll
    await this.pollAndBid();

    // Periodic poll
    this.pollTimer = setInterval(() => {
      this.pollAndBid().catch(err => {
        console.error(`[Bidder] Poll error: ${err.message}`);
      });
    }, this.config.pollIntervalMs);
  }

  stop(): void {
    this.isRunning = false;
    if (this.pollTimer) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    console.log("[Bidder] Stopped");
  }

  private connectRelay(): void {
    try {
      this.ws = new WebSocket(`${this.config.relayUrl}?role=prover`);

      this.ws.onopen = () => {
        console.log("[Bidder] Connected to relay");
        // Send heartbeat every 30s
        const heartbeat = setInterval(() => {
          if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify({ type: "heartbeat" }));
          } else {
            clearInterval(heartbeat);
          }
        }, 30_000);
      };

      this.ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data);
          if (msg.type === "error") {
            console.error(`[Bidder] Relay error: ${msg.message}`);
          }
        } catch {}
      };

      this.ws.onclose = () => {
        console.log("[Bidder] Disconnected from relay");
        if (this.isRunning) {
          this.reconnectTimer = setTimeout(() => this.connectRelay(), 5000);
        }
      };

      this.ws.onerror = () => {
        // onclose will fire after this
      };
    } catch (err: any) {
      console.error(`[Bidder] Connection failed: ${err.message}`);
      if (this.isRunning) {
        this.reconnectTimer = setTimeout(() => this.connectRelay(), 5000);
      }
    }
  }

  private async pollAndBid(): Promise<void> {
    const bids = await this.discoverBiddingTasks();
    if (bids.length === 0) return;

    const reputationScore = await this.fetchReputation();
    console.log(`[Bidder] Found ${bids.length} bidding task(s) (reputation: ${reputationScore})`);

    for (const bid of bids) {
      try {
        const fee = this.calculateFee(bid);
        const quote = this.createQuote(bid, fee, reputationScore);
        this.submitQuote(quote);
        console.log(`[Bidder] Quoted ${bid.taskSeed}: ${fee} micro-USDC (max: ${bid.maxFeePerExecution})`);
      } catch (err: any) {
        console.error(`[Bidder] Failed to quote ${bid.taskSeed}: ${err.message}`);
      }
    }
  }

  private async discoverBiddingTasks(): Promise<TaskBid[]> {
    const accounts = await (this.program.account as any).taskState.all();
    const bids: TaskBid[] = [];

    for (const acc of accounts) {
      const status = Object.keys(acc.account.status)[0];
      if (status !== "bidding" && status !== "reBidding") continue;

      const seed = Buffer.from(acc.account.userSeed).toString("utf-8").replace(/\0+$/, "");

      // Check if prover has enough stake
      // (simplified: in production, check prover profile stake vs min_stake_multiplier)

      bids.push({
        taskSeed: seed,
        owner: acc.account.owner,
        maxFeePerExecution: acc.account.maxFeePerExecution.toNumber(),
        schedule: acc.account.schedule,
      });
    }

    return bids;
  }

  /**
   * Calculate fee based on estimated API cost with markup.
   * In production, this would read the task config to estimate actual costs.
   */
  private calculateFee(bid: TaskBid): number {
    // Default estimate: base cost around 0.005 USDC per execution
    const estimatedCost = 5000; // 0.005 USDC in micro-USDC
    const fee = Math.ceil(estimatedCost * this.config.markup);

    // Don't exceed max fee
    return Math.min(Math.max(fee, this.config.minFee), bid.maxFeePerExecution);
  }

  private async fetchReputation(): Promise<number> {
    try {
      const [repPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("reputation"), this.wallet.publicKey.toBuffer()],
        this.program.programId
      );
      const rep = await (this.program.account as any).proverReputation.fetch(repPda);
      return rep.score as number;
    } catch {
      return 0;
    }
  }

  private createQuote(bid: TaskBid, fee: number, reputationScore: number): any {
    const timestamp = Date.now();
    const message = `${bid.taskSeed}:${fee}:${timestamp}`;
    const messageBytes = Buffer.from(message);

    // Sign with wallet keypair
    const keypair = (this.wallet as any).payer;
    const signature = nacl.sign.detached(messageBytes, keypair.secretKey);

    return {
      taskSeed: bid.taskSeed,
      proverWallet: this.wallet.publicKey.toBase58(),
      fee,
      reputationScore,
      timestamp,
      signature: Buffer.from(signature).toString("base64"),
    };
  }

  private submitQuote(quote: any): void {
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: "quote", quote }));
    } else {
      console.warn("[Bidder] Relay not connected, quote not sent");
    }
  }
}
