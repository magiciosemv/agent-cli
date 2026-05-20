import * as fs from "fs";
import * as path from "path";
import { createHash } from "crypto";

export interface StorageConfig {
  storage: "local";
  path: string;
}

export function storeOutput(
  config: StorageConfig,
  userSeed: string,
  cycle: number,
  output: any
): { cid: string; filePath: string } {
  const resolvedPath = config.path
    .replace("{user_seed}", userSeed)
    .replace("{cycle}", String(cycle));

  const dir = path.dirname(resolvedPath);
  fs.mkdirSync(dir, { recursive: true });

  const content = JSON.stringify(output, null, 2);
  fs.writeFileSync(resolvedPath, content, "utf-8");

  const cid = resolvedPath;

  return { cid, filePath: resolvedPath };
}

export function sha256(data: string): Buffer {
  return createHash("sha256").update(data).digest();
}
