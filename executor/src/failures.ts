import * as fs from "fs";

const FAILURES_FILE = "./failures.jsonl";

export interface FailureEntry {
  timestamp: string;
  userSeed: string;
  resultHash: string;
  cid: string;
  error: string;
  tokensUsed?: number;
  apiResponseHash?: string;
  apiResponseCid?: string;
}

export function logFailure(entry: FailureEntry): void {
  fs.appendFileSync(FAILURES_FILE, JSON.stringify(entry) + "\n");
}

export function readFailures(): FailureEntry[] {
  if (!fs.existsSync(FAILURES_FILE)) return [];
  const content = fs.readFileSync(FAILURES_FILE, "utf-8").trim();
  if (!content) return [];
  return content.split("\n").map((line) => JSON.parse(line));
}

export function removeFailure(index: number): void {
  const failures = readFailures();
  failures.splice(index, 1);
  if (failures.length === 0) {
    if (fs.existsSync(FAILURES_FILE)) fs.unlinkSync(FAILURES_FILE);
  } else {
    fs.writeFileSync(
      FAILURES_FILE,
      failures.map((f) => JSON.stringify(f)).join("\n") + "\n"
    );
  }
}
