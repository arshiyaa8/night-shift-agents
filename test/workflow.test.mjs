import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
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
import { checkpointSaver, readSavedCheckpoint } from "../src/checkpoint.mjs";
import { RunLogger } from "../src/logger.mjs";
import { DAY_MS, isDue, readSchedule, saveSchedule } from "../src/schedule.mjs";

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

test("resumes from the last durable step without repeating completed work", async (t) => {
  const directory = mkdtempSync(join(tmpdir(), "night-shift-resume-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const checkpointDir = join(directory, "checkpoints");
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
  const logger = new RunLogger("resume-test", { runsDir: join(directory, "runs") });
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
});

test("stores a daily schedule and reports due runs at the 24-hour boundary", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "night-shift-schedule-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "schedule.json");
  const schedule = {
    scheduleId: "research-digest",
    taskId: "digest",
    cadence: "daily",
    lastRunAt: "2026-12-17T02:00:00.000Z"
  };
  saveSchedule(schedule, file);

  assert.deepEqual(readSchedule(file), schedule);
  assert.equal(isDue(schedule, new Date("2026-12-18T01:59:59.999Z")), false);
  assert.equal(isDue(schedule, new Date("2026-12-18T02:00:00.000Z")), true);
  assert.match(readFileSync(file, "utf8"), /research-digest/);
});

test("initializes and persists a not-yet-due schedule on the first tick", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "night-shift-first-tick-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "schedule.json");

  const schedule = readSchedule(file);

  assert.equal(existsSync(file), true);
  assert.equal(schedule.cadence, "daily");
  assert.equal(isDue(schedule, new Date(Date.parse(schedule.lastRunAt) + DAY_MS - 1)), false);
  assert.equal(readSchedule(file).lastRunAt, schedule.lastRunAt);
});
