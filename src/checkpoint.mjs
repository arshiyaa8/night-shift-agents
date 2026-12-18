import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { CHECKPOINTS_DIR } from "./config.mjs";

export function getCheckpointFile(dir = CHECKPOINTS_DIR) {
  return join(dir, "checkpoint.json");
}

export function getHistoryFile(dir = CHECKPOINTS_DIR) {
  return join(dir, "checkpoints.jsonl");
}

export function hasSavedCheckpoint(dir = CHECKPOINTS_DIR) {
  return existsSync(getCheckpointFile(dir));
}

export function readSavedCheckpoint(dir = CHECKPOINTS_DIR) {
  const file = getCheckpointFile(dir);
  if (!existsSync(file)) {
    return null;
  }
  const saved = JSON.parse(readFileSync(file, "utf8"));
  if (!saved.checkpoint || !saved.checkpoint.state || !Array.isArray(saved.checkpoint.nextNodeIds)) {
    throw new Error(`Invalid Omega checkpoint format in ${file}`);
  }
  return saved;
}

export function clearSavedCheckpoint(dir = CHECKPOINTS_DIR) {
  const file = getCheckpointFile(dir);
  if (existsSync(file)) {
    unlinkSync(file);
  }
}

export function checkpointSaver(dir = CHECKPOINTS_DIR, logger = null, initialCompletedNodeIds = []) {
  mkdirSync(dir, { recursive: true });
  const checkpointFile = getCheckpointFile(dir);
  const tempFile = `${checkpointFile}.tmp`;
  const historyFile = getHistoryFile(dir);
  const completedNodeIds = new Set(initialCompletedNodeIds);

  return (event) => {
    if (event.kind !== "workflow.checkpointed") {
      return;
    }

    for (const nodeId of event.checkpoint.completedNodeIds) {
      if (!completedNodeIds.has(nodeId)) {
        logger?.log("step.completed", {
          nodeId,
          workflowRunId: event.workflowRunId,
          superstep: event.checkpoint.superstep
        });
        completedNodeIds.add(nodeId);
      }
    }

    const payload = {
      workflowRunId: event.workflowRunId,
      timestamp: new Date().toISOString(),
      checkpoint: event.checkpoint
    };

    writeFileSync(tempFile, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
    renameSync(tempFile, checkpointFile);

    const historyEntry = {
      timestamp: payload.timestamp,
      workflowRunId: event.workflowRunId,
      phase: event.checkpoint.phase,
      superstep: event.checkpoint.superstep,
      completedNodeIds: event.checkpoint.completedNodeIds,
      nextNodeIds: event.checkpoint.nextNodeIds
    };
    appendFileSync(historyFile, `${JSON.stringify(historyEntry)}\n`, "utf8");

    if (logger) {
      logger.log("workflow.checkpoint.saved", {
        workflowRunId: event.workflowRunId,
        superstep: event.checkpoint.superstep,
        phase: event.checkpoint.phase,
        completedNodeIds: event.checkpoint.completedNodeIds,
        nextNodeIds: event.checkpoint.nextNodeIds
      });
    }
  };
}
