import { randomUUID } from "node:crypto";
import {
  createOrResumeNightShift,
  eligibleOpenIssues,
  formatResumeMessage,
  isPollDue,
  nextPollTime,
  POLL_INTERVAL_MS
} from "./night-shift.mjs";
import { createGithubClient, hasTriageLabel } from "./github.mjs";
import { createGeminiModel } from "./models.mjs";
import { readSavedCheckpoint } from "./checkpoint.mjs";
import { RunLogger } from "./logger.mjs";
import { ensureDirectories, LOGS_DIR } from "./config.mjs";
import { NIGHT_SHIFT_FILE, markIssueProcessed, readJsonState, readProcessedIssues, writeJsonState } from "./state.mjs";
import { createIssueWorkflow, createRunner } from "./workflow.mjs";
import { generateMorningReport } from "./report.mjs";

const command = process.argv[2] || "run";

function issueFromCheckpoint(saved) {
  const issue = saved?.checkpoint?.state?.input?.issue;
  return Number.isInteger(issue?.number) ? issue : undefined;
}

function isUnfinishedTriage(saved) {
  return Boolean(issueFromCheckpoint(saved) && saved.checkpoint.phase !== "finished");
}

function getIssueText(issue) {
  return [
    `Title: ${issue.title}`,
    `URL: ${issue.html_url}`,
    `Body:\n${(issue.body || "(No description provided.)").slice(0, 12000)}`
  ].join("\n");
}

async function processIssue(issue, { model, github, shiftId, savedCheckpoint }) {
  const resume = isUnfinishedTriage(savedCheckpoint) &&
    issueFromCheckpoint(savedCheckpoint).number === issue.number;
  const runId = resume
    ? savedCheckpoint.checkpoint.state.input.runId
    : `${shiftId}-issue-${issue.number}-${randomUUID()}`;
  const logger = new RunLogger(runId);
  const message = resume
    ? formatResumeMessage(savedCheckpoint.timestamp, issue.number)
    : undefined;
  if (message) {
    console.log(message);
    logger.log("workflow.resumed", { issueNumber: issue.number, message });
  } else {
    logger.log("issue.started", { issueNumber: issue.number, title: issue.title });
  }

  const workflow = createIssueWorkflow(model, github);
  const runner = createRunner(model, github, logger, {
    initialCompletedNodeIds: resume ? savedCheckpoint.checkpoint.completedNodeIds : []
  });
  const input = resume
    ? savedCheckpoint.checkpoint.state.input
    : {
        runId,
        issue: { number: issue.number, title: issue.title, html_url: issue.html_url },
        issueText: getIssueText(issue)
      };
  const result = resume
    ? await runner.resume(workflow, { input }, { checkpoint: savedCheckpoint.checkpoint })
    : await runner.run(workflow, { input });

  if (result.status !== "succeeded") {
    throw new Error(`Triage workflow for issue ${issue.number} ended with status ${result.status}.`);
  }
  markIssueProcessed(issue.number);
  logger.log("issue.completed", {
    issueNumber: issue.number,
    result: result.output
  });
  console.log(`Triaged issue #${issue.number}; run log: ${logger.getCommittedLogPath()}`);
}

async function recoverCheckpoint(model, github, shiftId) {
  const saved = readSavedCheckpoint();
  const issue = issueFromCheckpoint(saved);
  if (!issue) {
    return;
  }
  const processed = readProcessedIssues();
  if (saved.checkpoint.phase === "finished") {
    if (!processed.has(issue.number)) {
      markIssueProcessed(issue.number);
    }
    return;
  }
  await processIssue(issue, { model, github, shiftId, savedCheckpoint: saved });
}

async function pollOpenIssues({ model, github, shiftId, logger }) {
  const issues = await github.listOpenIssues();
  const candidates = eligibleOpenIssues(issues, readProcessedIssues(), hasTriageLabel);
  logger.log("poll.issues_found", { count: candidates.length });
  for (const issue of candidates) {
    await processIssue(issue, { model, github, shiftId });
  }
  return candidates.length;
}

async function runOnce() {
  const model = createGeminiModel();
  const github = createGithubClient();
  const shiftId = `manual-${new Date().toISOString().replace(/[:.]/g, "-")}`;
  const logger = new RunLogger(shiftId);
  await recoverCheckpoint(model, github, shiftId);
  const count = await pollOpenIssues({ model, github, shiftId, logger });
  logger.log("poll.completed", { count });
}

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export async function runNightShift({
  model = createGeminiModel(),
  github = createGithubClient(),
  stateFile = NIGHT_SHIFT_FILE,
  now = () => new Date(),
  sleep = wait
} = {}) {
  let shift = createOrResumeNightShift(readJsonState(stateFile, null), now());
  writeJsonState(stateFile, shift);
  const logger = new RunLogger(shift.shiftId);
  logger.log("night_shift.started", { startedAt: shift.startedAt, endsAt: shift.endsAt });
  await recoverCheckpoint(model, github, shift.shiftId);

  while (now().getTime() < Date.parse(shift.endsAt)) {
    if (isPollDue(shift, now())) {
      shift = { ...shift, lastPollAt: now().toISOString() };
      writeJsonState(stateFile, shift);
      logger.log("poll.started", { pollAt: shift.lastPollAt });
      try {
        const count = await pollOpenIssues({ model, github, shiftId: shift.shiftId, logger });
        logger.log("poll.completed", { count, pollAt: shift.lastPollAt });
      } catch (error) {
        logger.log("poll.failed", { error: error.message, pollAt: shift.lastPollAt });
        console.error(`Issue poll failed; the shift will retry at its next 15-minute interval: ${error.message}`);
      }
      continue;
    }

    const pollAt = nextPollTime(shift).getTime() + POLL_INTERVAL_MS;
    const remaining = Date.parse(shift.endsAt) - now().getTime();
    await sleep(Math.max(0, Math.min(pollAt - now().getTime(), remaining)));
  }

  logger.log("night_shift.completed", { completedAt: now().toISOString() });
  const report = generateMorningReport({ logsDir: LOGS_DIR, shiftId: shift.shiftId });
  console.log(`Morning report written to ${report.outputPath}`);
  console.log(`Night shift complete. Run log: ${logger.getCommittedLogPath()}`);
}

async function main() {
  ensureDirectories();
  if (command === "report") {
    const report = generateMorningReport({
      logsDir: LOGS_DIR,
      shiftId: process.argv[3]
    });
    console.log(`Morning report written to ${report.outputPath}`);
  } else if (command === "run" || command === "resume") {
    await runOnce();
  } else if (command === "night-shift") {
    await runNightShift();
  } else {
    throw new Error("Usage: node src/index.mjs [run|resume|night-shift|report [shift-id]]");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
