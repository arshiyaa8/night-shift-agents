export const POLL_INTERVAL_MS = 15 * 60 * 1000;
export const MIN_SHIFT_DURATION_MS = 6 * 60 * 60 * 1000;

export function formatResumeMessage(stoppedAt, issueNumber) {
  return `stopped at ${stoppedAt}, resumed from issue ${issueNumber}`;
}

export function createOrResumeNightShift(savedState, now = new Date()) {
  if (savedState?.endsAt && Date.parse(savedState.endsAt) > now.getTime()) {
    return savedState;
  }
  return {
    shiftId: `night-shift-${now.toISOString().replace(/[:.]/g, "-")}`,
    startedAt: now.toISOString(),
    endsAt: new Date(now.getTime() + MIN_SHIFT_DURATION_MS).toISOString(),
    lastPollAt: null
  };
}

export function isPollDue(shift, now = new Date()) {
  return !shift.lastPollAt ||
    now.getTime() >= Date.parse(shift.lastPollAt) + POLL_INTERVAL_MS;
}

export function nextPollTime(shift) {
  return shift.lastPollAt
    ? new Date(Date.parse(shift.lastPollAt) + POLL_INTERVAL_MS)
    : new Date(shift.startedAt);
}

export function eligibleOpenIssues(issues, processedIssueNumbers, hasTriageLabel) {
  return issues.filter((issue) =>
    !issue.pull_request &&
    issue.state === "open" &&
    !processedIssueNumbers.has(issue.number) &&
    !hasTriageLabel(issue)
  );
}
