import { spawn } from "child_process";
import chalk from "chalk";
import { getProjectRoot } from "../format";

interface RunOptions {
  seed: string;
}

export async function runCommand(opts: RunOptions): Promise<void> {
  const seed = opts.seed;
  if (!seed) {
    console.log(chalk.red("必须指定 --seed"));
    process.exit(1);
  }

  const executorDir = `${getProjectRoot()}/executor`;

  console.log(chalk.cyan(`执行任务: ${seed}`));
  console.log(chalk.gray(`工作目录: ${executorDir}`));
  console.log("");

  const child = spawn("npx", ["ts-node", "src/index.ts", "--once", seed], {
    cwd: executorDir,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env },
  });

  let stdout = "";
  let stderr = "";

  child.stdout.on("data", (data: Buffer) => {
    const text = data.toString();
    stdout += text;
    process.stdout.write(text);
  });

  child.stderr.on("data", (data: Buffer) => {
    const text = data.toString();
    stderr += text;
    process.stderr.write(text);
  });

  const exitCode = await new Promise<number>((resolve) => {
    child.on("close", (code) => resolve(code ?? 1));
  });

  console.log("");
  if (exitCode === 0) {
    console.log(chalk.green("执行完成"));
  } else {
    console.log(chalk.red(`执行失败 (exit code: ${exitCode})`));
    process.exit(exitCode);
  }
}
