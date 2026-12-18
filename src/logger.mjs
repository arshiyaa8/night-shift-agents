import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { RUNS_DIR } from "./config.mjs";

export class RunLogger {
  constructor(runId, options = {}) {
    this.runId = String(runId || `run_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "_");
    this.runsDir = options.runsDir || RUNS_DIR;
    mkdirSync(this.runsDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    this.logFile = join(this.runsDir, `${timestamp}_${this.runId}.jsonl`);
  }

  log(event, data = {}) {
    const entry = {
      timestamp: new Date().toISOString(),
      runId: this.runId,
      event,
      ...data
    };
    appendFileSync(this.logFile, `${JSON.stringify(entry)}\n`, "utf8");
    return entry;
  }

  getLogPath() {
    return this.logFile;
  }
}
