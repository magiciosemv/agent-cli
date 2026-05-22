import * as cron from "node-cron";
import { Program, AnchorProvider, Wallet, BN } from "@coral-xyz/anchor";
import { PublicKey, SystemProgram } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { x402Guard, InsufficientFundsError, TaskNotActiveError, EstimatedCostExceedsMaxError } from "./guard";
import { LlmAnalysisRunner, LlmAnalysisConfig } from "./tasks/llm-analysis";
import { HttpFetchRunner, HttpFetchConfig } from "./tasks/http-fetch";
import { storeOutput, sha256, StorageConfig } from "./storage";
import { logFailure, readFailures, removeFailure } from "./failures";

/**
 * V2 Executor — exclusive execution mode with lease check and frozen tracking.
 *
 * Key differences from V1 AgentExecutor:
 * - Uses `recordExecutionV2` instead of `recordExecution`
 * - Checks `leaseProver == wallet.publicKey` before execution
 * - Supports tasks where owner != prover (separate taskOwner)
 * - Displays frozen_amount changes after execution
 * - Handles consecutive_user_failures tracking
 */
export class AgentExecutorV2 {
  private program: Program<any>;
  private wallet: Wallet;
  private userSeed: string;
  private taskOwner: PublicKey;
  private taskPda: PublicKey;
  private llmRunner: LlmAnalysisRunner;
  private httpRunner: HttpFetchRunner;
  private isRunning = false;

  constructor(
    program: Program<any>,
    wallet: Wallet,
    userSeed: string,
    taskOwner?: PublicKey,
  ) {
    this.program = program;
    this.wallet = wallet;
    this.userSeed = userSeed;
    this.taskOwner = taskOwner ?? wallet.publicKey;
    this.llmRunner = new LlmAnalysisRunner(
      process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "",
      process.env.LLM_BASE_URL
    );
    this.httpRunner = new HttpFetchRunner();

    const seedBytes = Buffer.alloc(32);
    Buffer.from(userSeed).copy(seedBytes);
    [this.taskPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("task"), this.taskOwner.toBuffer(), seedBytes],
      program.programId
    );
  }

  /**
   * Fetch the current task state, checking V2 lease and status.
   */
  private async fetchTaskState(): Promise<any> {
    try {
      return await (this.program.account as any).taskState.fetch(this.taskPda);
    } catch {
      throw new TaskNotActiveError(this.taskPda, "not_found");
    }
  }

  /**
   * Verify the current wallet is the lease holder for this V2 task.
   * Throws if the lease belongs to another prover or task is not Active.
   */
  private async verifyLease(taskState: any): Promise<void> {
    const status = Object.keys(taskState.status)[0];

    if (status === "bidding" || status === "reBidding" || status === "leaseExpired") {
      throw new TaskNotActiveError(this.taskPda, status);
    }

    if (status !== "active") {
      throw new TaskNotActiveError(this.taskPda, status);
    }

    const leaseProver = taskState.leaseProver as PublicKey;
    if (!leaseProver.equals(PublicKey.default) && !leaseProver.equals(this.wallet.publicKey)) {
      throw new TaskNotActiveError(this.taskPda, "lease_owned_by_other");
    }
  }

  async start(): Promise<void> {
    const taskState = await this.fetchTaskState();
    const status = Object.keys(taskState.status)[0];
    console.log(
      `[V2:${this.userSeed}] Task loaded: type=${JSON.stringify(taskState.taskType)}, schedule=${taskState.schedule}, status=${status}`
    );

    await this.verifyLease(taskState);

    const configPath = path.resolve(`./configs/${this.userSeed}.json`);
    const extConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));

    await this.retryPendingWrites();

    const schedule = taskState.schedule as string;
    if (!cron.validate(schedule)) {
      console.error(`[V2:${this.userSeed}] Invalid cron expression: ${schedule}`);
      return;
    }

    const EXECUTION_TIMEOUT = 180_000; // 3 minutes

    const executeTaskCore = async () => {
      const log = (msg: string) => console.error(`[V2:${this.userSeed}] ${msg}`);

      try {
        log("Step 1/7: Verifying lease...");
        const freshState = await this.fetchTaskState();
        await this.verifyLease(freshState);

        log("Step 2/7: Retrying pending writes...");
        await this.retryPendingWrites();

        const taskType = Object.keys(freshState.taskType)[0];
        const estimatedTokens = this.estimateTokens(taskType, extConfig);
        log(`Step 3/7: Checking guard (est. ${estimatedTokens} tokens)...`);
        await x402Guard(this.program, this.taskPda, estimatedTokens);

        let output;
        let tokensUsed = 0;
        let apiResponseHash: Buffer = Buffer.alloc(32, 0);
        let apiResponseCid = "";

        log(`Step 4/7: Running task (${taskType})...`);
        if (taskType === "llmAnalysis") {
          const llmConfig = extConfig as LlmAnalysisConfig;
          if (!llmConfig.api_key || !llmConfig.base_url) {
            const model = llmConfig.model || "";
            const isGemini = model.startsWith("gemini");
            if (!llmConfig.api_key) {
              llmConfig.api_key = isGemini
                ? process.env.GEMINI_API_KEY
                : process.env.DEEPSEEK_API_KEY || process.env.LLM_API_KEY || "";
            }
            if (!llmConfig.base_url) {
              llmConfig.base_url = isGemini
                ? process.env.GEMINI_BASE_URL
                : process.env.DEEPSEEK_BASE_URL || process.env.LLM_BASE_URL;
            }
          }
          output = await this.llmRunner.run(llmConfig);
          tokensUsed = output.metadata?.tokens_used ?? 0;

          if (output.rawApiResponse) {
            const apiResponseJson = JSON.stringify(output.rawApiResponse);
            apiResponseHash = sha256(apiResponseJson);

            const state2 = await this.fetchTaskState();
            const currentCycle = state2.executionsDone.toNumber();

            const apiStorageConfig: StorageConfig = {
              storage: "local",
              path: `./outputs/${this.userSeed}/api-response/{cycle}.json`,
            };
            const { cid: apiCid } = storeOutput(
              apiStorageConfig, this.userSeed, currentCycle, output.rawApiResponse
            );
            apiResponseCid = apiCid;
          }
        } else if (taskType === "httpFetch") {
          output = await this.httpRunner.run(extConfig as HttpFetchConfig);
        } else {
          throw new Error(`Unknown task type: ${taskType}`);
        }

        log("Step 5/7: Storing output...");
        const storageConfig: StorageConfig = extConfig.output || {
          storage: "local",
          path: `./outputs/${this.userSeed}/output/{cycle}.json`,
        };
        const state3 = await this.fetchTaskState();
        const cycle = state3.executionsDone.toNumber();
        const { cid } = storeOutput(storageConfig, this.userSeed, cycle, output);

        const resultHash = sha256(JSON.stringify(output));

        const frozenBefore = state3.frozenAmount?.toNumber() ?? 0;

        log("Step 6/7: Writing to chain (V2)...");
        await this.writeToChainV2(resultHash, cid, tokensUsed, apiResponseHash, apiResponseCid);

        // Read frozen amount after execution
        const state4 = await this.fetchTaskState();
        const frozenAfter = state4.frozenAmount?.toNumber() ?? 0;

        log(`Step 7/7: Done. Cycle #${cycle} recorded (tokens: ${tokensUsed}, frozen: ${(frozenBefore/1e6).toFixed(6)} → ${(frozenAfter/1e6).toFixed(6)} USDC)`);
      } catch (innerErr: any) {
        if (innerErr instanceof InsufficientFundsError ||
            innerErr instanceof TaskNotActiveError ||
            innerErr instanceof EstimatedCostExceedsMaxError) {
          throw innerErr;
        }
        log(`ERROR at step: ${innerErr.message}`);
        log(`STACK: ${innerErr.stack}`);
        throw innerErr;
      }
    };

    const executeTask = async () => {
      if (this.isRunning) {
        console.log(`[V2:${this.userSeed}] Previous execution still running, skipping`);
        return;
      }
      this.isRunning = true;
      const timeout = setTimeout(() => {
        console.error(`[V2:${this.userSeed}] Execution timed out after ${EXECUTION_TIMEOUT / 1000}s`);
        this.isRunning = false;
      }, EXECUTION_TIMEOUT);
      try {
        await executeTaskCore();
      } catch (err: any) {
        if (err instanceof InsufficientFundsError) {
          console.error(`[V2:${this.userSeed}] Skipped: insufficient escrow balance (topup to resume)`);
        } else if (err instanceof TaskNotActiveError) {
          console.error(`[V2:${this.userSeed}] Skipped: ${err.message}`);
        } else if (err instanceof EstimatedCostExceedsMaxError) {
          console.error(`[V2:${this.userSeed}] Skipped: ${err.message}`);
        } else {
          console.error(`[V2:${this.userSeed}] Execution failed: ${err.message}`);
          console.error(`[V2:${this.userSeed}] STACK_START`);
          console.error(err.stack || 'no stack');
          console.error(`[V2:${this.userSeed}] STACK_END`);
        }
        if (err.resultHash !== undefined) {
          logFailure({
            timestamp: new Date().toISOString(),
            userSeed: this.userSeed,
            resultHash: err.resultHash?.toString("hex") || "",
            cid: err.cid || "",
            error: err.message,
            tokensUsed: err.tokensUsed,
            apiResponseHash: err.apiResponseHash?.toString("hex"),
            apiResponseCid: err.apiResponseCid,
          });
        }
      } finally {
        clearTimeout(timeout);
        this.isRunning = false;
      }
    };

    // Run immediately, then cron takes over
    process.stdout.write(`[V2:${this.userSeed}] Running initial execution...\n`);
    executeTask().catch(err => {
      process.stderr.write(`[V2:${this.userSeed}] INITIAL EXECUTION ERROR: ${err.message}\n${err.stack}\n`);
    });

    cron.schedule(schedule, executeTask);
    console.log(`[V2:${this.userSeed}] Cron job started: ${schedule}`);
  }

  /**
   * V2 chain write — uses recordExecutionV2 with separate taskOwner.
   */
  private async writeToChainV2(
    resultHash: Buffer,
    cid: string,
    tokensUsed: number = 0,
    apiResponseHash: Buffer = Buffer.alloc(32, 0),
    apiResponseCid: string = "",
  ): Promise<void> {
    try {
      const taskState = await this.fetchTaskState();
      const cycle = taskState.executionsDone.toNumber();

      const [execPda] = PublicKey.findProgramAddressSync(
        [
          Buffer.from("exec"),
          this.taskPda.toBuffer(),
          new BN(cycle).toArrayLike(Buffer, "le", 8),
        ],
        this.program.programId
      );

      await (this.program.methods as any)
        .recordExecutionV2(
          new BN(cycle),
          Array.from(resultHash),
          cid,
          new BN(tokensUsed),
          Array.from(apiResponseHash),
          apiResponseCid,
        )
        .accounts({
          prover: this.wallet.publicKey,
          taskState: this.taskPda,
          executionRecord: execPda,
          escrow: taskState.escrow,
          systemProgram: SystemProgram.programId,
        })
        .rpc();
    } catch (err: any) {
      const onChainErr: any = new Error(`On-chain write failed: ${err.message}`);
      onChainErr.resultHash = resultHash;
      onChainErr.cid = cid;
      throw onChainErr;
    }
  }

  private async retryPendingWrites(): Promise<void> {
    const failures = readFailures();
    for (let i = failures.length - 1; i >= 0; i--) {
      try {
        const resultHash = Buffer.from(failures[i].resultHash, "hex");
        const apiHashStr = failures[i].apiResponseHash;
        const apiHash = apiHashStr
          ? Buffer.from(apiHashStr, "hex")
          : Buffer.alloc(32, 0);
        await this.writeToChainV2(
          resultHash,
          failures[i].cid,
          failures[i].tokensUsed ?? 0,
          apiHash,
          failures[i].apiResponseCid ?? "",
        );
        removeFailure(i);
        console.log(`[V2:${this.userSeed}] Retried pending write succeeded`);
      } catch {
        // Still failing, keep in queue
      }
    }
  }

  private estimateTokens(taskType: string, config: any): number {
    if (taskType !== "llmAnalysis") return 0;

    const promptText = config.prompt || "";
    const dataLen = config.data_source ? 8000 : 0;
    const promptChars = promptText.length + dataLen;
    const estimatedPromptTokens = Math.ceil(promptChars / 3);
    const estimatedOutputTokens = 2000;
    const safetyMultiplier = 1.2;

    return Math.ceil((estimatedPromptTokens + estimatedOutputTokens) * safetyMultiplier);
  }

  /** Run task once, store locally, do NOT write to chain. For debugging. */
  async runOnce(): Promise<{ cycle: number; tokensUsed: number; result: any }> {
    const taskState = await this.fetchTaskState();
    const taskType = Object.keys(taskState.taskType)[0];
    const schedule = taskState.schedule as string;

    console.log(`[V2:${this.userSeed}] Task: type=${taskType}, schedule=${schedule}, owner=${this.taskOwner.toBase58()}`);

    await this.verifyLease(taskState);

    const configPath = path.resolve(`./configs/${this.userSeed}.json`);
    const extConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));

    const estimatedTokens = this.estimateTokens(taskType, extConfig);
    console.log(`[V2:${this.userSeed}] Guard check (est. ${estimatedTokens} tokens)...`);
    await x402Guard(this.program, this.taskPda, estimatedTokens);

    console.log(`[V2:${this.userSeed}] Running task (${taskType})...`);
    let output: any;
    let tokensUsed = 0;

    if (taskType === "llmAnalysis") {
      const llmConfig = extConfig as LlmAnalysisConfig;
      if (!llmConfig.api_key || !llmConfig.base_url) {
        const model = llmConfig.model || "";
        const isGemini = model.startsWith("gemini");
        if (!llmConfig.api_key) {
          llmConfig.api_key = isGemini
            ? process.env.GEMINI_API_KEY
            : process.env.DEEPSEEK_API_KEY || process.env.LLM_API_KEY || "";
        }
        if (!llmConfig.base_url) {
          llmConfig.base_url = isGemini
            ? process.env.GEMINI_BASE_URL
            : process.env.DEEPSEEK_BASE_URL || process.env.LLM_BASE_URL;
        }
      }
      output = await this.llmRunner.run(llmConfig);
      tokensUsed = output.metadata?.tokens_used ?? 0;
    } else if (taskType === "httpFetch") {
      output = await this.httpRunner.run(extConfig as HttpFetchConfig);
    } else {
      throw new Error(`Unknown task type: ${taskType}`);
    }

    const freshState = await this.fetchTaskState();
    const cycle = freshState.executionsDone.toNumber();
    const storageConfig: StorageConfig = extConfig.output || {
      storage: "local",
      path: `./outputs/${this.userSeed}/output/{cycle}.json`,
    };
    const { cid } = storeOutput(storageConfig, this.userSeed, cycle, output);

    const frozenAmount = freshState.frozenAmount?.toNumber() ?? 0;
    console.log(`[V2:${this.userSeed}] Result stored locally (cycle #${cycle}, tokens: ${tokensUsed}, frozen: ${(frozenAmount/1e6).toFixed(6)} USDC)`);
    console.log(`[V2:${this.userSeed}] Output: ${JSON.stringify(output.result ?? output, null, 2).slice(0, 2000)}`);

    return { cycle, tokensUsed, result: output.result ?? output };
  }
}
