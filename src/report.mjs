import { readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { LOGS_DIR } from "./config.mjs";

function readLogEntries(logsDir) {
  const files = readdirSync(logsDir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".jsonl"))
    .map((entry) => entry.name)
    .sort();
  const entries = [];

  for (const fileName of files) {
    const filePath = join(logsDir, fileName);
    const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
    for (let index = 0; index < lines.length; index += 1) {
      if (!lines[index].trim()) {
        continue;
      }
      try {
        entries.push(JSON.parse(lines[index]));
      } catch (error) {
        throw new Error(`Invalid JSON in ${filePath}:${index + 1}: ${error.message}`);
      }
    }
  }

  return entries;
}

function latestCompletedShiftId(entries) {
  const completed = entries
    .filter((entry) => entry.event === "night_shift.completed" && entry.runId)
    .sort((left, right) => Date.parse(right.completedAt) - Date.parse(left.completedAt));
  if (!completed.length) {
    throw new Error("No completed night shift was found in the run logs.");
  }
  return completed[0].runId;
}

function formatLocalDateTime(value) {
  return new Intl.DateTimeFormat("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short"
  }).format(new Date(value));
}

function localDateStamp(value) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date(value));
  const values = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]));
  return `${values.year}-${values.month}-${values.day}`;
}

function escapeMarkdown(value) {
  return String(value)
    .replace(/[\r\n]+/g, " ")
    .replace(/([\\`*_])/g, "\\$1");
}

function summarizeShift(entries, shiftId) {
  const shiftEntries = entries.filter((entry) => entry.runId === shiftId);
  const started = shiftEntries.find((entry) => entry.event === "night_shift.started");
  const completed = shiftEntries
    .filter((entry) => entry.event === "night_shift.completed")
    .sort((left, right) => Date.parse(right.completedAt) - Date.parse(left.completedAt))[0];

  if (!started?.startedAt || !started?.endsAt || !completed?.completedAt) {
    throw new Error(`Shift ${shiftId} does not have complete start and completion events.`);
  }

  const issueEntries = entries.filter((entry) =>
    typeof entry.runId === "string" &&
    entry.runId.startsWith(`${shiftId}-issue-`)
  );
  const titles = new Map();
  const completedIssues = new Map();
  const resumedIssues = new Set();

  for (const entry of issueEntries) {
    if (!Number.isInteger(entry.issueNumber)) {
      continue;
    }
    if (entry.event === "issue.started" && entry.title) {
      titles.set(entry.issueNumber, entry.title);
    } else if (entry.event === "workflow.resumed") {
      resumedIssues.add(entry.issueNumber);
    } else if (entry.event === "issue.completed") {
      completedIssues.set(entry.issueNumber, entry);
    }
  }

  const pollEvents = shiftEntries.filter((entry) =>
    ["poll.started", "poll.completed", "poll.failed"].includes(entry.event)
  );
  const failedPolls = pollEvents.filter((entry) => entry.event === "poll.failed");
  const triagedIssues = [...completedIssues.keys()]
    .sort((left, right) => left - right)
    .map((number) => ({
      number,
      title: titles.get(number) || "Title was not recorded",
      commentPosted: completedIssues.get(number).result?.alreadyPosted === false
    }));

  return {
    shiftId,
    startedAt: started.startedAt,
    endsAt: completed.completedAt,
    durationMs: Date.parse(completed.completedAt) - Date.parse(started.startedAt),
    pollsStarted: pollEvents.filter((entry) => entry.event === "poll.started").length,
    pollsCompleted: pollEvents.filter((entry) => entry.event === "poll.completed").length,
    pollsFailed: failedPolls.length,
    failureMessages: [...new Set(failedPolls.map((entry) => entry.error).filter(Boolean))],
    triagedIssues,
    resumedIssues: [...resumedIssues].sort((left, right) => left - right)
  };
}

export function formatMorningReport(summary) {
  const hours = Math.floor(summary.durationMs / (60 * 60 * 1000));
  const minutes = Math.floor((summary.durationMs % (60 * 60 * 1000)) / (60 * 1000));
  const commentsPosted = summary.triagedIssues.filter((issue) => issue.commentPosted).length;
  const resumedIssueNumbers = summary.resumedIssues.map((number) => `#${number}`).join(", ");
  const resumedIssueWord = summary.resumedIssues.length === 1 ? "issue" : "issues";
  const issueCountWord = summary.triagedIssues.length === 1 ? "issue" : "issues";
  const commentCountWord = commentsPosted === 1 ? "comment" : "comments";
  const commentVerb = commentsPosted === 1 ? "was" : "were";
  const failedPollCountWord = summary.pollsFailed === 1 ? "cycle" : "cycles";
  const failedPollVerb = summary.pollsFailed === 1 ? "was" : "were";
  const resumedIssuesLine = resumedIssueNumbers
    ? `- Recovered and completed ${resumedIssueWord} ${resumedIssueNumbers} after interruption.`
    : null;
  const pollFailureSummary = summary.pollsFailed
    ? `${summary.pollsFailed} polling ${failedPollCountWord} failed and ${failedPollVerb} retried`
    : "no failures";
  const lines = [
    `# Morning report — ${formatLocalDateTime(summary.endsAt).split(" at ")[0]}`,
    "",
    `**Shift:** ${formatLocalDateTime(summary.startedAt)} – ${formatLocalDateTime(summary.endsAt)}`,
    `**Status:** Completed · ${hours}h ${minutes}m`,
    "",
    "Good morning — here is what happened while you were asleep.",
    "",
    "## Overnight results",
    `- **${summary.triagedIssues.length} ${issueCountWord}** completed.`,
    ...(commentsPosted
      ? [`- **${commentsPosted} explanatory ${commentCountWord}** ${commentVerb} posted.`]
      : []),
    `- **${summary.pollsCompleted} of ${summary.pollsStarted} polling cycles** completed successfully; ${pollFailureSummary}.`,
    ...(resumedIssuesLine ? [resumedIssuesLine] : []),
    "",
    "## Issues completed",
    ...(summary.triagedIssues.length
      ? summary.triagedIssues.map((issue) => `- #${issue.number} — ${escapeMarkdown(issue.title)}`)
      : ["- No completed issue workflows were recorded."]),
    "",
    "## Notes",
    "- This report is reconstructed from the existing JSONL run logs; no issue triage was re-run.",
    "- Historical logs do not include the classifier's selected labels, so no label breakdown is reported.",
    ...(summary.failureMessages.length
      ? [`- Recorded polling errors: ${summary.failureMessages.map(escapeMarkdown).join("; ")}`]
      : []),
    ""
  ];

  return lines.join("\n");
}

export function generateMorningReport({
  logsDir = LOGS_DIR,
  reportsDir = "reports",
  shiftId
} = {}) {
  const entries = readLogEntries(logsDir);
  const selectedShiftId = shiftId || latestCompletedShiftId(entries);
  const summary = summarizeShift(entries, selectedShiftId);
  const report = formatMorningReport(summary);
  const outputPath = join(reportsDir, `morning-report-${localDateStamp(summary.endsAt)}.md`);

  mkdirSync(reportsDir, { recursive: true });
  writeFileSync(outputPath, report, "utf8");

  return { outputPath, report, summary };
}
