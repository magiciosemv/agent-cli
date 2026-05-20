import * as cron from "node-cron";
import { Program, AnchorProvider, Wallet, BN } from "@coral-xyz/anchor";
import { PublicKey } from "@solana/web3.js";
import * as fs from "fs";
import * as path from "path";
import { getAccount } from "@solana/spl-token";
import { x402Guard, InsufficientFundsError, TaskNotActiveError, EstimatedCostExceedsMaxError } from "./guard";
import { LlmAnalysisRunner, LlmAnalysisConfig } from "./tasks/llm-analysis";
import { HttpFetchRunner, HttpFetchConfig } from "./tasks/http-fetch";
import { storeOutput, sha256, StorageConfig } from "./storage";
import { logFailure, readFailures, removeFailure } from "./failures";

export class AgentExecutor {
  private program: Program<any>;
  private wallet: Wallet;
  private userSeed: string;
  private taskPda: PublicKey;
  private llmRunner: LlmAnalysisRunner;
  private httpRunner: HttpFetchRunner;
  private isRunning = false;

  constructor(program: Program<any>, wallet: Wallet, userSeed: string) {
    this.program = program;
    this.wallet = wallet;
    this.userSeed = userSeed;
    this.llmRunner = new LlmAnalysisRunner(
      process.env.LLM_API_KEY || process.env.OPENAI_API_KEY || "",
      process.env.LLM_BASE_URL
    );
    this.httpRunner = new HttpFetchRunner();

    const seedBytes = Buffer.alloc(32);
    Buffer.from(userSeed).copy(seedBytes);
    [this.taskPda] = PublicKey.findProgramAddressSync(
      [Buffer.from("task"), wallet.publicKey.toBuffer(), seedBytes],
      program.programId
    );
  }

  async start(): Promise<void> {
    const accounts = this.program.account as any;
    const taskState = await accounts.taskState.fetch(this.taskPda);
    console.log(
      `[${this.userSeed}] Task loaded: type=${JSON.stringify(taskState.taskType)}, schedule=${taskState.schedule}`
    );

    const configPath = path.resolve(`./configs/${this.userSeed}.json`);
    const extConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    const configHash = sha256(JSON.stringify(extConfig));
    // Note: In production, verify configHash matches taskState.taskHash

    await this.retryPendingWrites();

    const schedule = taskState.schedule as string;
    if (!cron.validate(schedule)) {
      console.error(`[${this.userSeed}] Invalid cron expression: ${schedule}`);
      return;
    }

    const EXECUTION_TIMEOUT = 180_000; // 3 minutes

    const executeTaskCore = async () => {
      const log = (msg: string) => console.error(`[${this.userSeed}] ${msg}`);

      try {
      log("Step 1/6: Retrying pending writes...");
      await this.retryPendingWrites();

      const taskType = Object.keys(taskState.taskType)[0];
      const estimatedTokens = this.estimateTokens(taskType, extConfig);
      log(`Step 2/6: Checking guard (est. ${estimatedTokens} tokens)...`);
      await x402Guard(this.program, this.taskPda, estimatedTokens);

      let output;
      let tokensUsed = 0;
      let apiResponseHash: Buffer = Buffer.alloc(32, 0);
      let apiResponseCid = "";

      log(`Step 3/6: Running task (${taskType})...`);
      if (taskType === "llmAnalysis") {
        const llmConfig = extConfig as LlmAnalysisConfig;
        // Resolve API key/base_url from env if not in config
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

        // Compute API response fingerprint and store raw response
        if (output.rawApiResponse) {
          const apiResponseJson = JSON.stringify(output.rawApiResponse);
          apiResponseHash = sha256(apiResponseJson);

          // Get actual cycle before storing
          const freshState = await (this.program.account as any).taskState.fetch(this.taskPda);
          const currentCycle = freshState.executionsDone.toNumber();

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

      log("Step 4/6: Storing output...");
      const storageConfig: StorageConfig = extConfig.output || {
        storage: "local",
        path: `./outputs/${this.userSeed}/output/{cycle}.json`,
      };
      const freshState = await (this.program.account as any).taskState.fetch(this.taskPda);
      const cycle = freshState.executionsDone.toNumber();
      const { cid } = storeOutput(storageConfig, this.userSeed, cycle, output);

      const resultHash = sha256(JSON.stringify(output));

      log("Step 5/6: Writing to chain...");
      await this.writeToChain(resultHash, cid, tokensUsed, apiResponseHash, apiResponseCid);
      log("Step 6/6: Done.");

      console.log(`[${this.userSeed}] Execution #${cycle} recorded on-chain (tokens: ${tokensUsed})`);
      } catch (innerErr: any) {
        // Guard errors are handled cleanly by the outer catch — don't dump stack here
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
        console.log(`[${this.userSeed}] Previous execution still running, skipping`);
        return;
      }
      this.isRunning = true;
      const timeout = setTimeout(() => {
        console.error(`[${this.userSeed}] Execution timed out after ${EXECUTION_TIMEOUT / 1000}s`);
        this.isRunning = false;
      }, EXECUTION_TIMEOUT);
      try {
        await executeTaskCore();
      } catch (err: any) {
        if (err instanceof InsufficientFundsError) {
          console.error(`[${this.userSeed}] Skipped: insufficient escrow balance (topup to resume)`);
        } else if (err instanceof TaskNotActiveError) {
          console.error(`[${this.userSeed}] Skipped: task is not active`);
        } else if (err instanceof EstimatedCostExceedsMaxError) {
          console.error(`[${this.userSeed}] Skipped: ${err.message}`);
        } else {
          console.error(`[${this.userSeed}] Execution failed: ${err.message}`);
          console.error(`[${this.userSeed}] STACK_START`);
          console.error(err.stack || 'no stack');
          console.error(`[${this.userSeed}] STACK_END`);
          if (err.cause) console.error(`[${this.userSeed}]   cause: ${err.cause.message || err.cause}`);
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

    // Run immediately on start, then cron takes over
    process.stdout.write(`[${this.userSeed}] Running initial execution...\n`);
    executeTask().catch(err => {
      process.stderr.write(`[${this.userSeed}] INITIAL EXECUTION ERROR: ${err.message}\n${err.stack}\n`);
    });

    cron.schedule(schedule, executeTask);
    console.log(`[${this.userSeed}] Cron job started: ${schedule}`);
  }

  private async writeToChain(
    resultHash: Buffer,
    cid: string,
    tokensUsed: number = 0,
    apiResponseHash: Buffer = Buffer.alloc(32, 0),
    apiResponseCid: string = "",
  ): Promise<void> {
    try {
      const taskState = await (this.program.account as any).taskState.fetch(this.taskPda);
      const cycle = taskState.executionsDone.toNumber();

      const cycleLe = new Uint8Array(8);
      new DataView(cycleLe.buffer).setBigUint64(0, BigInt(cycle), true);

      const [execPda] = PublicKey.findProgramAddressSync(
        [Buffer.from("exec"), this.taskPda.toBuffer(), Buffer.from(cycleLe)],
        this.program.programId
      );

      await (this.program.methods as any)
        .recordExecution(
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
          proverTokenAccount: await this.getProverTokenAccount(taskState.escrow),
          tokenProgram: new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"),
          systemProgram: new PublicKey("11111111111111111111111111111111"),
        })
        .rpc();
    } catch (err: any) {
      const onChainErr: any = new Error(`On-chain write failed: ${err.message}`);
      onChainErr.resultHash = resultHash;
      onChainErr.cid = cid;
      throw onChainErr;
    }
  }

  private async getProverTokenAccount(escrowAddress: PublicKey): Promise<PublicKey> {
    const escrowInfo = await getAccount(this.program.provider.connection, escrowAddress);
    const mint = escrowInfo.mint;

    const [ata] = PublicKey.findProgramAddressSync(
      [this.wallet.publicKey.toBuffer(), new PublicKey("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA").toBuffer(), mint.toBuffer()],
      new PublicKey("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL")
    );
    return ata;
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
        await this.writeToChain(
          resultHash,
          failures[i].cid,
          failures[i].tokensUsed ?? 0,
          apiHash,
          failures[i].apiResponseCid ?? "",
        );
        removeFailure(i);
        console.log(`[${this.userSeed}] Retried pending write succeeded`);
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
    const accounts = this.program.account as any;
    const taskState = await accounts.taskState.fetch(this.taskPda);
    const taskType = Object.keys(taskState.taskType)[0];
    const schedule = taskState.schedule as string;

    console.log(`[${this.userSeed}] Task: type=${taskType}, schedule=${schedule}`);

    const configPath = path.resolve(`./configs/${this.userSeed}.json`);
    const extConfig = JSON.parse(fs.readFileSync(configPath, "utf-8"));

    // Guard check
    const estimatedTokens = this.estimateTokens(taskType, extConfig);
    console.log(`[${this.userSeed}] Guard check (est. ${estimatedTokens} tokens)...`);
    await x402Guard(this.program, this.taskPda, estimatedTokens);

    // Execute
    console.log(`[${this.userSeed}] Running task (${taskType})...`);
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

    // Store locally only (no chain write)
    const freshState = await accounts.taskState.fetch(this.taskPda);
    const cycle = freshState.executionsDone.toNumber();
    const storageConfig: StorageConfig = extConfig.output || {
      storage: "local",
      path: `./outputs/${this.userSeed}/output/{cycle}.json`,
    };
    const { cid } = storeOutput(storageConfig, this.userSeed, cycle, output);

    console.log(`[${this.userSeed}] Result stored locally (cycle #${cycle}, tokens: ${tokensUsed})`);
    console.log(`[${this.userSeed}] Output: ${JSON.stringify(output.result ?? output, null, 2).slice(0, 2000)}`);

    return { cycle, tokensUsed, result: output.result ?? output };
  }
}
