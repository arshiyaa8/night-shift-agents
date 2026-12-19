import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { functionModel } from "@future-agi/omega-core/testing";
import { checkpointSaver, readSavedCheckpoint } from "../src/checkpoint.mjs";
import { createGithubClient, hasTriageLabel, parseClassification } from "../src/github.mjs";
import { createGeminiModel } from "../src/models.mjs";
import {
  createOrResumeNightShift,
  eligibleOpenIssues,
  formatResumeMessage,
  isPollDue,
  MIN_SHIFT_DURATION_MS,
  nextPollTime,
  POLL_INTERVAL_MS
} from "../src/night-shift.mjs";
import { RunLogger } from "../src/logger.mjs";
import { markIssueProcessed, readProcessedIssues } from "../src/state.mjs";
import { createIssueWorkflow, createRunner } from "../src/workflow.mjs";

function createTestRunner(tools, onEvent) {
  const registry = new ToolRegistry();
  for (const definition of tools) {
    registry.register(definition);
  }
  return new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: registry, providers: new ProviderRegistry() }),
    agents: [],
    onEvent
  });
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" }
  });
}

test("resumes from the last durable step without repeating completed work", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "night-shift-resume-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const checkpointDir = join(directory, "checkpoints");
  const runsDir = join(directory, "runs");
  const logsDir = join(directory, "logs");
  const calls = [];
  const tools = [
    tool({
      name: "first_effect",
      description: "Record the first side effect.",
      inputSchema: {},
      execute: () => {
        calls.push("first");
        return { completed: true };
      }
    }),
    tool({
      name: "second_effect",
      description: "Record the second side effect.",
      inputSchema: {},
      execute: () => {
        calls.push("second");
        return { completed: true };
      }
    })
  ];
  const workflow = defineWorkflow({
    id: "resume-test",
    name: "Checkpoint recovery test",
    steps: [
      inputStep(),
      toolStep("first", "first_effect", { arguments: {} }),
      toolStep("second", "second_effect", { arguments: {} }),
      outputStep("final", { inputFrom: "nodes.second.content" })
    ]
  }).workflow;
  const logger = new RunLogger("resume-test", { runsDir, logsDir });
  const save = checkpointSaver(checkpointDir, logger);
  const interrupted = await createTestRunner(tools, (event) => {
    if (event.kind !== "workflow.checkpointed") {
      return;
    }
    if (event.checkpoint.phase !== "failed") {
      save(event);
    }
    if (event.checkpoint.completedNodeIds.includes("first") && event.checkpoint.phase !== "failed") {
      throw new Error("Simulated process interruption after the first committed step.");
    }
  }).run(workflow, { input: { task: "test" } });

  assert.equal(interrupted.status, "failed");
  const saved = readSavedCheckpoint(checkpointDir);
  assert.ok(saved.checkpoint.completedNodeIds.includes("first"));
  assert.deepEqual(calls, ["first"]);

  const resumed = await createTestRunner(
    tools,
    checkpointSaver(checkpointDir, logger, saved.checkpoint.completedNodeIds)
  ).resume(workflow, { input: saved.checkpoint.state.input }, { checkpoint: saved.checkpoint });

  assert.equal(resumed.status, "succeeded");
  assert.deepEqual(calls, ["first", "second"]);
  const [runLog] = readdirSync(runsDir);
  const [committedLog] = readdirSync(logsDir);
  assert.equal(committedLog, runLog);
  assert.equal(readFileSync(join(runsDir, runLog), "utf8"), readFileSync(join(logsDir, committedLog), "utf8"));
  assert.match(readFileSync(join(logsDir, committedLog), "utf8"), /"event":"step.completed"/);
});

test("reads only open issues and excludes pull requests", async () => {
  const client = createGithubClient({
    repository: "octo/example",
    token: "test-token",
    fetchImpl: async (url, options) => {
      assert.match(url, /\/issues\?state=open/);
      assert.equal(options.headers.Authorization, "Bearer test-token");
      return jsonResponse([
        { number: 12, state: "open", labels: [], title: "Bug" },
        { number: 13, state: "open", labels: [], pull_request: { url: "https://api.github.com/pulls/13" } }
      ]);
    }
  });

  assert.deepEqual((await client.listOpenIssues()).map((issue) => issue.number), [12]);
});

test("creates missing category labels and posts an explanatory comment only once", async () => {
  const calls = [];
  let commentExists = false;
  const client = createGithubClient({
    repository: "octo/example",
    token: "test-token",
    fetchImpl: async (url, options) => {
      const path = new URL(url).pathname;
      calls.push({ path, method: options.method || "GET", body: options.body });
      if (path.endsWith("/labels") && !options.method) {
        return jsonResponse([]);
      }
      if (path.endsWith("/labels") && options.method === "POST") {
        return jsonResponse({ name: "bug" }, 201);
      }
      if (path.endsWith("/issues/12/labels")) {
        return jsonResponse([{ name: "bug" }], 200);
      }
      if (path.endsWith("/issues/12/comments") && !options.method) {
        return jsonResponse(commentExists ? [{ body: "<!-- night-shift-triage:12 -->" }] : []);
      }
      if (path.endsWith("/issues/12/comments") && options.method === "POST") {
        commentExists = true;
        return jsonResponse({ body: JSON.parse(options.body).body }, 201);
      }
      throw new Error(`Unexpected mocked GitHub request: ${options.method} ${path}`);
    }
  });

  await client.addTriageLabel(12, "bug");
  assert.deepEqual(await client.addTriageComment(12, "bug", "This reports a crash."), {
    alreadyPosted: false,
    marker: "<!-- night-shift-triage:12 -->"
  });
  assert.deepEqual(await client.addTriageComment(12, "bug", "This reports a crash."), {
    alreadyPosted: true,
    marker: "<!-- night-shift-triage:12 -->"
  });
  assert.equal(calls.filter((call) => call.method === "POST" && call.path.endsWith("/comments")).length, 1);
});

test("runs both agents and applies the category with the generated explanation", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "night-shift-agents-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const effects = [];
  const github = {
    addTriageLabel: async (number, label) => effects.push({ action: "label", number, label }),
    addTriageComment: async (number, label, comment) => {
      effects.push({ action: "comment", number, label, comment });
      return { alreadyPosted: false };
    }
  };
  const model = functionModel({
    id: "test-gemini",
    respond: (request) => {
      const prompt = String(request.messages.findLast((message) => message.role === "user").content);
      return prompt.includes("Write a short comment")
        ? "This reports unexpected behavior, so the bug label is appropriate."
        : JSON.stringify({ label: "bug", explanation: "Reports a reproducible crash." });
    }
  });
  const logger = new RunLogger("issue-42", {
    runsDir: join(directory, "runs"),
    logsDir: join(directory, "logs")
  });
  const runner = createRunner(model, github, logger, {
    checkpointDir: join(directory, "checkpoints")
  });
  const workflow = createIssueWorkflow(model, github);
  const result = await runner.run(workflow, {
    input: {
      runId: "issue-42",
      issue: { number: 42, title: "Application crashes", html_url: "https://github.com/octo/example/issues/42" },
      issueText: "Title: Application crashes\nBody: The application crashes at startup."
    }
  });

  assert.equal(result.status, "succeeded");
  assert.deepEqual(effects, [
    { action: "label", number: 42, label: "bug" },
    {
      action: "comment",
      number: 42,
      label: "bug",
      comment: "This reports unexpected behavior, so the bug label is appropriate."
    }
  ]);
});

test("validates Gemini classification output and filters already-triaged issues", () => {
  assert.deepEqual(parseClassification('```json\n{"label":"docs","explanation":"Requests an update to the setup guide."}\n```'), {
    label: "docs",
    explanation: "Requests an update to the setup guide."
  });
  assert.throws(() => parseClassification('{"label":"urgent","explanation":"Wrong label"}'), /supported label/);
  const issues = [
    { number: 1, state: "open", labels: [] },
    { number: 2, state: "open", labels: [{ name: "feature" }] },
    { number: 3, state: "open", labels: [], pull_request: {} },
    { number: 4, state: "closed", labels: [] }
  ];
  assert.deepEqual(
    eligibleOpenIssues(issues, new Set(), hasTriageLabel).map((issue) => issue.number),
    [1]
  );
});

test("persists completed issue numbers across process restarts", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "night-shift-state-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "processed-issues.json");

  markIssueProcessed(14, file);
  markIssueProcessed(9, file);

  assert.deepEqual([...readProcessedIssues(file)], [9, 14]);
});

test("runs a six-hour shift with 15-minute polling and resumes the saved window", () => {
  const now = new Date("2026-12-18T02:00:00.000Z");
  const shift = createOrResumeNightShift(null, now);
  const restarted = createOrResumeNightShift(shift, new Date("2026-12-18T04:00:00.000Z"));

  assert.equal(Date.parse(shift.endsAt) - Date.parse(shift.startedAt), MIN_SHIFT_DURATION_MS);
  assert.equal(POLL_INTERVAL_MS, 15 * 60 * 1000);
  assert.equal(restarted.shiftId, shift.shiftId);
  assert.equal(formatResumeMessage("2026-12-18T03:00:00.000Z", 27), "stopped at 2026-12-18T03:00:00.000Z, resumed from issue 27");
  assert.equal(isPollDue(restarted, now), true);
  assert.equal(isPollDue({ ...shift, lastPollAt: now.toISOString() }, new Date(now.getTime() + POLL_INTERVAL_MS - 1)), false);
  assert.equal(nextPollTime({ ...shift, lastPollAt: now.toISOString() }).getTime(), now.getTime() + POLL_INTERVAL_MS);
});

test("configures the live Gemini provider from GOOGLE_API_KEY", () => {
  const originalKey = process.env.GOOGLE_API_KEY;
  process.env.GOOGLE_API_KEY = "test-key-not-used-for-network";
  try {
    const model = createGeminiModel();
    assert.equal(model.id, "google:gemini-3.5-flash-lite");
  } finally {
    if (originalKey === undefined) {
      delete process.env.GOOGLE_API_KEY;
    } else {
      process.env.GOOGLE_API_KEY = originalKey;
    }
  }
});
