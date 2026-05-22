import * as fs from "fs";
import * as path from "path";
import * as crypto from "crypto";
import * as readline from "readline";
import ora from "ora";
import chalk from "chalk";
import { createTask, CreateTaskParams } from "../../../sdk/dist/tasks";
import { createTaskV2, CreateTaskV2Params } from "../../../sdk/dist/tasks-v2";
import { loadProgram, explorerTxUrl, getProjectRoot } from "../format";
import { PublicKey } from "@solana/web3.js";

interface CreateOptions {
  seed?: string;
  type?: string;
  schedule?: string;
  taskDef?: string;
  deposit?: string;
  fee?: string;
  maxFee?: string;
  maxRuns?: string;
  prover?: string;
  v2?: boolean;
  leaseCycles?: string;
}

// Tiered fee structure per model
interface TieredFee {
  baseFee: number;           // USDC per execution (covers includedTokens)
  includedTokens: number;    // tokens covered by baseFee
  tokenRate: number;         // USDC per token beyond includedTokens
  maxFeePerExecution: number; // worst-case ceiling
}

const MODEL_FEES: Record<string, TieredFee> = {
  "deepseek-v4-flash": {
    baseFee: 0.003, includedTokens: 1000, tokenRate: 0.000002, maxFeePerExecution: 0.02,
  },
  "deepseek-v4-pro": {
    baseFee: 0.01, includedTokens: 1000, tokenRate: 0.000008, maxFeePerExecution: 0.08,
  },
  "gemini-2.5-pro": {
    baseFee: 0.01, includedTokens: 1000, tokenRate: 0.00001, maxFeePerExecution: 0.10,
  },
  "gemini-2.5-flash": {
    baseFee: 0.003, includedTokens: 1000, tokenRate: 0.000003, maxFeePerExecution: 0.03,
  },
  "gemini-2.5-flash-lite": {
    baseFee: 0.002, includedTokens: 1000, tokenRate: 0.000002, maxFeePerExecution: 0.02,
  },
};

// Model → provider config (env var names for API key and base URL)
const MODEL_PROVIDERS: Record<string, { keyEnv: string; urlEnv: string; defaultUrl: string }> = {
  "deepseek-v4-flash":    { keyEnv: "DEEPSEEK_API_KEY", urlEnv: "DEEPSEEK_BASE_URL", defaultUrl: "https://api.deepseek.com" },
  "deepseek-v4-pro":      { keyEnv: "DEEPSEEK_API_KEY", urlEnv: "DEEPSEEK_BASE_URL", defaultUrl: "https://api.deepseek.com" },
  "gemini-2.5-pro":       { keyEnv: "GEMINI_API_KEY",   urlEnv: "GEMINI_BASE_URL",   defaultUrl: "https://generativelanguage.googleapis.com/v1beta/openai/" },
  "gemini-2.5-flash":     { keyEnv: "GEMINI_API_KEY",   urlEnv: "GEMINI_BASE_URL",   defaultUrl: "https://generativelanguage.googleapis.com/v1beta/openai/" },
  "gemini-2.5-flash-lite":{ keyEnv: "GEMINI_API_KEY",   urlEnv: "GEMINI_BASE_URL",   defaultUrl: "https://generativelanguage.googleapis.com/v1beta/openai/" },
};

const MODEL_LIST = Object.keys(MODEL_FEES);

function ask(rl: readline.Interface, question: string): Promise<string> {
  return new Promise((resolve) => {
    rl.question(question, (answer) => resolve(answer.trim()));
  });
}

async function choose(
  rl: readline.Interface,
  question: string,
  options: string[]
): Promise<string> {
  console.log(question);
  options.forEach((opt, i) => console.log(`  ${i + 1}) ${opt}`));
  const answer = await ask(rl, chalk.gray("  选择 (输入编号或名称): "));
  const idx = parseInt(answer, 10);
  if (idx >= 1 && idx <= options.length) return options[idx - 1];
  if (options.includes(answer)) return answer;
  console.log(chalk.red("  无效选择，使用第一个选项"));
  return options[0];
}

async function promptTaskDef(
  rl: readline.Interface,
  taskType: "llmAnalysis" | "httpFetch",
  seed: string
): Promise<{ config: any; configPath: string }> {
  const configsDir = path.join(getProjectRoot(), "executor/configs");
  if (!fs.existsSync(configsDir)) fs.mkdirSync(configsDir, { recursive: true });
  const configPath = path.join(configsDir, `${seed}.json`);

  if (taskType === "llmAnalysis") {
    const prompt = await ask(rl, chalk.cyan("  分析指令 (prompt): "));
    const data_source = await ask(
      rl,
      chalk.cyan("  抓取 URL (可选，直接回车跳过): ")
    );

    // Show models with provider labels and tiered pricing
    const modelLabels = MODEL_LIST.map((m) => {
      const provider = m.startsWith("gemini") ? "Gemini" : "DeepSeek";
      const fee = MODEL_FEES[m];
      return `${m}  (${provider}, base=${fee.baseFee} + overage, max=${fee.maxFeePerExecution} USDC)`;
    });
    const modelIdx = await choose(rl, chalk.cyan("  选择模型:"), modelLabels);
    const model = MODEL_LIST[modelLabels.indexOf(modelIdx)] || modelIdx;

    // Resolve API key and base URL from env
    const provider = MODEL_PROVIDERS[model];
    const config: any = { prompt, model };
    if (provider) {
      const apiKey = process.env[provider.keyEnv];
      const baseUrl = process.env[provider.urlEnv] || provider.defaultUrl;
      if (apiKey) config.api_key = apiKey;
      if (baseUrl) config.base_url = baseUrl;
    }
    if (data_source) config.data_source = data_source;
    config.output = {
      storage: "local",
      path: `./outputs/${seed}/output/{cycle}.json`,
    };

    return { config, configPath };
  } else {
    const url = await ask(rl, chalk.cyan("  抓取 URL: "));
    const method = (await choose(rl, chalk.cyan("  HTTP 方法:"), [
      "GET",
      "POST",
    ])) as string;

    let body: string | undefined;
    if (method === "POST") {
      const bodyInput = await ask(rl, chalk.cyan("  请求体 (JSON 字符串，可选): "));
      if (bodyInput) body = bodyInput;
    }

    console.log(chalk.gray("  jq 查询: 从 JSON 响应中提取字段，如 .data.price（仅 JSON API 有效）"));
    const jq_query = await ask(
      rl,
      chalk.cyan("  jq 查询 (可选，回车跳过): ")
    );

    const config: any = { url, method };
    if (body) config.body = body;
    if (jq_query) config.jq_query = jq_query;
    config.output = {
      storage: "local",
      path: `./outputs/${seed}/output/{cycle}.json`,
    };

    return { config, configPath };
  }
}

export async function createCommand(opts: CreateOptions): Promise<void> {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
  });

  try {
    // --- Resolve missing params interactively ---
    const seed = opts.seed || (await ask(rl, chalk.cyan("任务名称 (seed): ")));
    if (!seed) {
      console.log(chalk.red("seed 不能为空"));
      process.exit(1);
    }

    let taskType = opts.type as "llmAnalysis" | "httpFetch" | undefined;
    if (!taskType) {
      taskType = (await choose(rl, chalk.cyan("任务类型:"), [
        "llmAnalysis  — 抓取网页/数据，用 LLM 分析提取（适合非结构化内容）",
        "httpFetch    — 抓取 JSON API，直接提取数据（适合结构化 API）",
      ])) as "llmAnalysis" | "httpFetch";
    // Normalize: extract type name before "  —"
    if (taskType.includes("—")) taskType = taskType.split("—")[0].trim() as "llmAnalysis" | "httpFetch";
    }

    let schedule = opts.schedule;
    if (!schedule) {
      const input = await ask(
        rl,
        chalk.cyan('执行频率 (cron，如 "*/5 * * * *" = 每5分钟): ')
      );
      schedule = input || "*/5 * * * *";
    }

    // Task def: use provided file or auto-generate
    let configPath: string;
    let config: any;

    if (opts.taskDef && fs.existsSync(opts.taskDef)) {
      configPath = path.resolve(opts.taskDef);
      config = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    } else {
      console.log(chalk.bold("\n  配置任务执行内容:"));
      const result = await promptTaskDef(rl, taskType, seed);
      config = result.config;
      configPath = result.configPath;

      // Save config file
      fs.writeFileSync(configPath, JSON.stringify(config, null, 2) + "\n");
      console.log(chalk.green(`  配置已保存: ${configPath}`));
    }

    // Fee: auto-determine from model or use provided
    let feeConfig: TieredFee;
    if (opts.fee) {
      const flatFee = parseFloat(opts.fee);
      feeConfig = { baseFee: flatFee, includedTokens: 0, tokenRate: 0, maxFeePerExecution: flatFee };
    } else if (taskType === "llmAnalysis" && config.model) {
      feeConfig = MODEL_FEES[config.model] || { baseFee: 0.01, includedTokens: 0, tokenRate: 0, maxFeePerExecution: 0.01 };
      console.log(
        chalk.gray(`  Fee 自动设置: base=${feeConfig.baseFee}, included=${feeConfig.includedTokens} tokens, rate=${feeConfig.tokenRate}/token, max=${feeConfig.maxFeePerExecution} USDC (模型: ${config.model})`)
      );
    } else {
      feeConfig = { baseFee: 0.01, includedTokens: 0, tokenRate: 0, maxFeePerExecution: 0.01 };
      console.log(chalk.gray(`  Fee 默认: ${feeConfig.baseFee} USDC (flat)`));
    }

    // Allow --max-fee to override the model default
    if (opts.maxFee) {
      const userMaxFee = parseFloat(opts.maxFee);
      if (userMaxFee < feeConfig.baseFee) {
        console.log(chalk.red(`  --max-fee (${userMaxFee}) 不能小于 base fee (${feeConfig.baseFee})`));
        process.exit(1);
      }
      feeConfig.maxFeePerExecution = userMaxFee;
      console.log(chalk.gray(`  Max fee 覆盖为: ${userMaxFee} USDC`));
    } else if (feeConfig.tokenRate > 0) {
      // Interactive: let user confirm or override max fee
      const maxFeeInput = await ask(
        rl,
        chalk.cyan(`  单次最大费用 (默认 ${feeConfig.maxFeePerExecution} USDC，回车使用默认): `)
      );
      if (maxFeeInput) {
        const userMaxFee = parseFloat(maxFeeInput);
        if (userMaxFee < feeConfig.baseFee) {
          console.log(chalk.red(`  最大费用 (${userMaxFee}) 不能小于 base fee (${feeConfig.baseFee})`));
          process.exit(1);
        }
        feeConfig.maxFeePerExecution = userMaxFee;
      }
    }

    // Warn if max_fee = base_fee with tiered pricing — overage executions will be skipped
    if (feeConfig.tokenRate > 0 && feeConfig.maxFeePerExecution === feeConfig.baseFee) {
      console.log(chalk.yellow(`  ⚠ max_fee = base_fee：超出 ${feeConfig.includedTokens} tokens 的执行将被跳过`));
    }

    // Deposit (optional)
    let deposit: number;
    if (opts.deposit) {
      deposit = parseFloat(opts.deposit);
    } else {
      const input = await ask(
        rl,
        chalk.cyan("存入 USDC 金额 (可选，直接回车跳过): ")
      );
      deposit = input ? parseFloat(input) : 0;
    }

    const maxRuns = opts.maxRuns ? parseInt(opts.maxRuns, 10) : 0;
    const prover = opts.prover ? new PublicKey(opts.prover) : undefined;

    rl.close();

    // --- Execute ---
    const spinner = ora("Creating task...").start();
    const program = loadProgram();

    const taskDefContent = fs.readFileSync(configPath, "utf-8");
    const taskHash = crypto
      .createHash("sha256")
      .update(taskDefContent)
      .digest();

    const USDC_DECIMALS = 1e6;

    const leaseCycles = opts.leaseCycles ? parseInt(opts.leaseCycles, 10) : 100;

    let txSig: string;

    if (opts.v2) {
      // V2 mode: use createTaskV2, prover defaults to Pubkey.default (Bidding)
      const params: CreateTaskV2Params = {
        seed,
        taskType,
        schedule,
        taskHash: Buffer.from(taskHash),
        prover: prover ?? PublicKey.default,
        baseFee: Math.round(feeConfig.baseFee * USDC_DECIMALS),
        includedTokens: feeConfig.includedTokens,
        tokenRate: Math.round(feeConfig.tokenRate * USDC_DECIMALS),
        maxFeePerExecution: Math.round(feeConfig.maxFeePerExecution * USDC_DECIMALS),
        maxExecutions: maxRuns,
        initialDeposit: Math.round(deposit * USDC_DECIMALS),
        leaseCycles,
      };

      spinner.text = "Creating V2 task (Bidding mode)...";
      txSig = await createTaskV2(program, params);
    } else {
      const params: CreateTaskParams = {
        seed,
        taskType,
        schedule,
        taskHash: Buffer.from(taskHash),
        prover,
        baseFee: Math.round(feeConfig.baseFee * USDC_DECIMALS),
        includedTokens: feeConfig.includedTokens,
        tokenRate: Math.round(feeConfig.tokenRate * USDC_DECIMALS),
        maxFeePerExecution: Math.round(feeConfig.maxFeePerExecution * USDC_DECIMALS),
        maxExecutions: maxRuns,
        initialDeposit: Math.round(deposit * USDC_DECIMALS),
      };

      spinner.text = "Sending transaction...";
      txSig = await createTask(program, params);
    }

    spinner.succeed("Task created successfully!");
    console.log("");
    console.log(chalk.bold("Seed:       ") + seed);
    console.log(chalk.bold("Type:       ") + taskType);
    console.log(chalk.bold("Schedule:   ") + schedule);
    console.log(chalk.bold("Config:     ") + configPath);
    console.log(chalk.bold("Deposit:    ") + (deposit > 0 ? deposit.toFixed(1) + " USDC" : "无 (可用 topup 充值)"));
    console.log(chalk.bold("Base Fee:   ") + feeConfig.baseFee.toFixed(4) + " USDC (incl. " + feeConfig.includedTokens + " tokens)");
    console.log(chalk.bold("Token Rate: ") + feeConfig.tokenRate.toFixed(8) + " USDC/token");
    console.log(chalk.bold("Max Fee:    ") + feeConfig.maxFeePerExecution.toFixed(4) + " USDC");
    console.log(
      chalk.bold("Max Runs:   ") + (maxRuns > 0 ? maxRuns : "unlimited")
    );
    if (opts.v2) {
      console.log(chalk.bold("Mode:       ") + chalk.cyan("V2 (Bidding)"));
      console.log(chalk.bold("Lease:      ") + leaseCycles + " cycles");
      console.log(chalk.dim("  Task entered Bidding state. Use `agent-cli bid --seed " + seed + "` to view."));
      console.log(chalk.dim("  Owner: use `agent-cli assign --seed " + seed + " --prover <pubkey>` to assign lease."));
    }
    console.log(chalk.bold("Tx:         ") + chalk.cyan(txSig));
    console.log(
      chalk.bold("Explorer:   ") + chalk.underline(explorerTxUrl(txSig))
    );
    console.log("");
    console.log(
      chalk.gray("启动 executor: cd executor && npx ts-node src/index.ts ") +
        chalk.bold(seed)
    );
  } catch (err: any) {
    rl.close();
    const msg = err.message || String(err);
    if (msg.includes("already in use") || msg.includes("already been initialized")) {
      ora().fail("Seed 已存在");
      console.error(chalk.red(`  seed "${opts.seed || ''}" 在链上已存在，请更换名称。`));
      console.error(chalk.gray("  提示: 可在 seed 后加时间戳后缀，如 my-task-" + Date.now().toString(36).slice(-6)));
    } else {
      ora().fail("Failed to create task");
      console.error(chalk.red(msg));
    }
    process.exit(1);
  }
}
