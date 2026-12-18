import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { SCHEDULE_FILE } from "./config.mjs";

export const DAY_MS = 24 * 60 * 60 * 1000;

export function readSchedule(file = SCHEDULE_FILE) {
  if (!existsSync(file)) {
    const schedule = {
      scheduleId: "research-digest",
      taskId: "digest",
      cadence: "daily",
      lastRunAt: new Date().toISOString()
    };
    saveSchedule(schedule, file);
    return schedule;
  }
  const schedule = JSON.parse(readFileSync(file, "utf8"));
  if (schedule.cadence !== "daily" || Number.isNaN(Date.parse(schedule.lastRunAt))) {
    throw new Error(`Invalid nightly schedule in ${file}`);
  }
  return schedule;
}

export function saveSchedule(schedule, file = SCHEDULE_FILE) {
  mkdirSync(dirname(file), { recursive: true });
  const tempFile = `${file}.tmp`;
  writeFileSync(tempFile, `${JSON.stringify(schedule, null, 2)}\n`, "utf8");
  renameSync(tempFile, file);
}

export function isDue(schedule, now = new Date()) {
  const lastRun = new Date(schedule.lastRunAt);
  const nextRun = new Date(lastRun.getTime() + DAY_MS);
  return now >= nextRun;
}
