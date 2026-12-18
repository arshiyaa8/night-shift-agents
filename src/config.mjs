import { mkdirSync } from "node:fs";
import { resolve } from "node:path";

export const PROJECT_ROOT = resolve(process.cwd());
export const RUNS_DIR = resolve(process.env.RUNS_DIR || "runs");
export const CHECKPOINTS_DIR = resolve(process.env.CHECKPOINTS_DIR || "checkpoints");
export const DATA_DIR = resolve(process.env.DATA_DIR || "data");
export const SCHEDULE_FILE = resolve(process.env.SCHEDULE_FILE || "data/schedule.json");
export const RESEARCH_INPUT_FILE = resolve(process.env.RESEARCH_INPUT_FILE || "inputs/research-items.json");

export function ensureDirectories() {
  mkdirSync(RUNS_DIR, { recursive: true });
  mkdirSync(CHECKPOINTS_DIR, { recursive: true });
  mkdirSync(DATA_DIR, { recursive: true });
}
