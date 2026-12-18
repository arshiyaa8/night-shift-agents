import { isLive, liveOrScripted } from "@future-agi/omega-core/testing";

function lastUserContent(request) {
  const message = request.messages.findLast((item) => item.role === "user");
  return message?.content ?? "";
}

function serializedContent(content) {
  return typeof content === "string" ? content : JSON.stringify(content);
}

function analystReply(request) {
  const content = lastUserContent(request);
  const items = typeof content === "string" ? JSON.parse(content) : content;
  if (!Array.isArray(items)) {
    throw new Error("The analyst expected a JSON array of research items.");
  }
  const prioritized = [...items].sort((left, right) => {
    const priority = { high: 0, medium: 1, low: 2 };
    return (priority[left.priority] ?? 3) - (priority[right.priority] ?? 3);
  });
  const findings = prioritized.map((item) =>
    `- **${item.priority.toUpperCase()} | ${item.category} | ${item.title}:** ${item.summary} (Source: ${item.source})`
  );
  return { content: ["## Analyst review", ...findings].join("\n") };
}

function synthesizerReply(request) {
  const analysis = serializedContent(lastUserContent(request));
  return {
    content: [
      "# Nightly Research Digest",
      "",
      "The analyst reviewed the latest research items and ranked them by urgency.",
      "",
      analysis,
      "",
      "## Suggested follow-up",
      "Review high-priority findings with their source owners before the next report."
    ].join("\n")
  };
}

export const ANALYST_TURNS = [analystReply];
export const SYNTHESIZER_TURNS = [synthesizerReply];

export function createAnalystModel() {
  return liveOrScripted({
    scripted: {
      id: "scripted-research-analyst",
      turns: ANALYST_TURNS
    },
    maxCalls: 5
  });
}

export function createSynthesizerModel() {
  return liveOrScripted({
    scripted: {
      id: "scripted-digest-synthesizer",
      turns: SYNTHESIZER_TURNS
    },
    maxCalls: 5
  });
}

export { isLive };
