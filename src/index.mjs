import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createAnalystModel, createSynthesizerModel } from "./models.mjs";
import { checkpointSaver, readSavedCheckpoint } from "./checkpoint.mjs";
import { RunLogger } from "./logger.mjs";
import { createRunner, createWorkflow, InMemoryMemoryStore } from "./workflow.mjs";
import { ensureDirectories, PROJECT_ROOT } from "./config.mjs";
import { DAY_MS, isDue, readSchedule, saveSchedule } from "./schedule.mjs";

const command = process.argv[2] || "run";
const args = process.argv.slice(3);

function isResumable(saved) {
  return Boolean(saved && saved.checkpoint.phase !== "finished");
}

async function executeRun(options = {}) {
  const saved = readSavedCheckpoint();
  const shouldResume = isResumable(saved);
  if (options.resumeOnly && !shouldResume) {
    throw new Error("No unfinished checkpoint is available to resume.");
  }
  const checkpoint = shouldResume ? saved.checkpoint : undefined;
  const runId = checkpoint?.state.input.runId || randomUUID();
  const logger = new RunLogger(runId);
  const memoryStore = new InMemoryMemoryStore();
  const analystModel = createAnalystModel();
  const synthesizerModel = createSynthesizerModel();
  const workflow = createWorkflow(analystModel, synthesizerModel);

  logger.log(shouldResume ? "workflow.resuming" : "workflow.started", {
    ...(shouldResume
      ? { workflowRunId: saved.workflowRunId, nextNodeIds: checkpoint.nextNodeIds }
      : {})
  });

  const initialCompletedNodeIds = checkpoint?.completedNodeIds || [];
  let onEvent;
  if (options.crashAfterNode) {
    const saveCheckpoint = checkpointSaver(undefined, logger, initialCompletedNodeIds);
    onEvent = (event) => {
      saveCheckpoint(event);
      if (
        event.kind === "workflow.checkpointed" &&
        event.checkpoint.completedNodeIds.includes(options.crashAfterNode)
      ) {
        logger.log("workflow.interrupted", {
          nodeId: options.crashAfterNode,
          workflowRunId: event.workflowRunId
        });
        process.exit(75);
      }
    };
  }

  const runner = createRunner(memoryStore, analystModel, synthesizerModel, logger, {
    initialCompletedNodeIds,
    onEvent
  });
  const input = checkpoint?.state.input || { runId, startedAt: new Date().toISOString() };
  const result = checkpoint
    ? await runner.resume(workflow, { input }, { checkpoint })
    : await runner.run(workflow, { input });

  logger.log("workflow.finished", {
    status: result.status,
    workflowRunId: result.id,
    output: result.output
  });
  console.log(`Run ${result.status}. Log: ${logger.getLogPath()}`);
  if (result.output) {
    console.log(result.output);
  }
  if (result.status !== "succeeded") {
    process.exitCode = 1;
  }
  return result;
}

async function runTick() {
  const schedule = readSchedule();
  if (!isDue(schedule)) {
    console.log(`Not due. Next run: ${new Date(Date.parse(schedule.lastRunAt) + DAY_MS).toISOString()}`);
    return;
  }

  const scheduledFor = new Date(Date.parse(schedule.lastRunAt) + DAY_MS).toISOString();
  console.log(`Nightly research digest is due for ${scheduledFor}.`);
  const result = await executeRun();
  if (result.status === "succeeded") {
    schedule.lastRunAt = scheduledFor;
    saveSchedule(schedule);
    console.log(`Schedule advanced to ${schedule.lastRunAt}.`);
  }
}

async function runCrashDemo() {
  const entryPoint = fileURLToPath(import.meta.url);
  const child = spawn(process.execPath, [entryPoint, "run", "--crash-after-analyst"], {
    cwd: PROJECT_ROOT,
    env: process.env,
    stdio: "inherit"
  });
  const exitCode = await new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code) => resolve(code));
  });
  if (exitCode !== 75) {
    throw new Error(`Crash-demo child exited with ${exitCode}; expected the simulated interruption (75).`);
  }
  console.log("The child process stopped after the analyst checkpoint. Restarting from disk...");
  await executeRun({ resumeOnly: true });
}

async function main() {
  ensureDirectories();
  if (command === "run") {
    await executeRun({
      crashAfterNode: args.includes("--crash-after-analyst") ? "research_analyst" : undefined
    });
  } else if (command === "resume") {
    await executeRun({ resumeOnly: true });
  } else if (command === "tick") {
    await runTick();
  } else if (command === "crash-demo") {
    await runCrashDemo();
  } else {
    throw new Error("Usage: node src/index.mjs [run|resume|tick|crash-demo]");
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
