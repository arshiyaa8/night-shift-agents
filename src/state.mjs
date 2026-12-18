import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { DATA_DIR } from "./config.mjs";

export function readJsonState(file, fallback) {
  if (!existsSync(file)) {
    return fallback;
  }
  return JSON.parse(readFileSync(file, "utf8"));
}

export function writeJsonState(file, value) {
  mkdirSync(dirname(file), { recursive: true });
  const tempFile = `${file}.tmp`;
  writeFileSync(tempFile, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  renameSync(tempFile, file);
}

export const PROCESSED_ISSUES_FILE = join(DATA_DIR, "processed-issues.json");
export const NIGHT_SHIFT_FILE = join(DATA_DIR, "night-shift.json");

export function readProcessedIssues(file = PROCESSED_ISSUES_FILE) {
  const state = readJsonState(file, { processedIssueNumbers: [] });
  if (!Array.isArray(state.processedIssueNumbers) ||
      state.processedIssueNumbers.some((number) => !Number.isInteger(number))) {
    throw new Error(`Invalid processed-issue state in ${file}`);
  }
  return new Set(state.processedIssueNumbers);
}

export function markIssueProcessed(issueNumber, file = PROCESSED_ISSUES_FILE) {
  const processed = readProcessedIssues(file);
  processed.add(issueNumber);
  writeJsonState(file, { processedIssueNumbers: [...processed].sort((a, b) => a - b) });
}
