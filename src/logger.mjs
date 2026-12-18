import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { LOGS_DIR, RUNS_DIR } from "./config.mjs";

export class RunLogger {
  constructor(runId, options = {}) {
    this.runId = String(runId || `run_${Date.now()}`).replace(/[^a-zA-Z0-9_-]/g, "_");
    this.runsDir = options.runsDir || RUNS_DIR;
    this.logsDir = options.logsDir || LOGS_DIR;
    mkdirSync(this.runsDir, { recursive: true });
    mkdirSync(this.logsDir, { recursive: true });
    const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
    const fileName = `${timestamp}_${this.runId}.jsonl`;
    this.logFile = join(this.runsDir, fileName);
    this.committedLogFile = join(this.logsDir, fileName);
  }

  log(event, data = {}) {
    const entry = {
      timestamp: new Date().toISOString(),
      runId: this.runId,
      event,
      ...data
    };
    const line = `${JSON.stringify(entry)}\n`;
    appendFileSync(this.logFile, line, "utf8");
    appendFileSync(this.committedLogFile, line, "utf8");
    return entry;
  }

  getLogPath() {
    return this.logFile;
  }

  getCommittedLogPath() {
    return this.committedLogFile;
  }
}
