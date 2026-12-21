import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { generateMorningReport } from "../src/report.mjs";

test("generates a retrospective report from shift and issue logs", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "night-shift-report-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const logsDir = join(directory, "logs");
  const reportsDir = join(directory, "reports");
  mkdirSync(logsDir);
  const shiftId = "night-shift-test";
  const shiftEvents = [
    { runId: shiftId, event: "night_shift.started", startedAt: "2026-12-18T17:34:35.691Z", endsAt: "2026-12-18T23:34:35.691Z" },
    { runId: shiftId, event: "poll.started" },
    { runId: shiftId, event: "poll.completed", count: 1 },
    { runId: shiftId, event: "poll.failed", error: "Temporary API failure" },
    { runId: shiftId, event: "night_shift.completed", completedAt: "2026-12-18T23:34:35.694Z" }
  ];
  const issueEvents = [
    { runId: `${shiftId}-issue-42-attempt1`, event: "issue.started", issueNumber: 42, title: "Existing issue" },
    { runId: `${shiftId}-issue-42-attempt2`, event: "workflow.resumed", issueNumber: 42 },
    { runId: `${shiftId}-issue-42-attempt2`, event: "issue.completed", issueNumber: 42, result: { alreadyPosted: false } }
  ];
  writeFileSync(join(logsDir, "shift.jsonl"), `${shiftEvents.map(JSON.stringify).join("\n")}\n`);
  writeFileSync(join(logsDir, "issue.jsonl"), `${issueEvents.map(JSON.stringify).join("\n")}\n`);

  const { outputPath, report, summary } = generateMorningReport({ logsDir, reportsDir, shiftId });

  assert.equal(summary.triagedIssues.length, 1);
  assert.equal(summary.resumedIssues[0], 42);
  assert.equal(summary.pollsFailed, 1);
  assert.match(report, /\*\*1 explanatory comment\*\* was posted/);
  assert.match(report, /1 polling cycle failed and was retried/);
  assert.match(report, /issue #42 after interruption/);
  assert.match(report, /Historical logs do not include the classifier's selected labels/);
  assert.equal(readFileSync(outputPath, "utf8"), report);
});
