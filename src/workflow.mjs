import {
  AgentWorkflowRunner,
  OmegaRuntime,
  ProviderRegistry,
  ToolRegistry,
  agentStep,
  defineWorkflow,
  inputStep,
  outputStep,
  tool,
  toolStep
} from "@future-agi/omega-core";
import { InMemoryMemoryStore } from "@future-agi/omega-memory";
import { existsSync, readFileSync } from "node:fs";
import { CHECKPOINTS_DIR, RESEARCH_INPUT_FILE } from "./config.mjs";
import { checkpointSaver } from "./checkpoint.mjs";

export const ANALYST_SPEC = {
  id: "research-analyst",
  name: "Research Analyst",
  instructions: "Review every supplied research item, rank it by priority, and preserve its category, source, and key evidence. Return a concise, factual review.",
  tools: [],
  model: "analyst-model"
};

export const SYNTHESIZER_SPEC = {
  id: "digest-synthesizer",
  name: "Digest Synthesizer",
  instructions: "Turn the analyst's persisted findings into a concise nightly executive digest. Keep priorities and sources accurate and include a useful follow-up.",
  tools: [],
  model: "synthesizer-model"
};

function readResearchItems(file) {
  if (!existsSync(file)) {
    throw new Error(`Research input file does not exist: ${file}`);
  }
  const parsed = JSON.parse(readFileSync(file, "utf8"));
  if (!Array.isArray(parsed.items) || parsed.items.length === 0) {
    throw new Error(`Research input must contain a non-empty "items" array: ${file}`);
  }
  for (const [index, item] of parsed.items.entries()) {
    if (
      typeof item.id !== "string" ||
      typeof item.title !== "string" ||
      typeof item.summary !== "string" ||
      typeof item.category !== "string" ||
      typeof item.source !== "string" ||
      !["high", "medium", "low"].includes(item.priority)
    ) {
      throw new Error(`Research item ${index + 1} has missing or invalid fields: ${file}`);
    }
  }
  return parsed.items;
}

export function createTools(memoryStore, inputFile = RESEARCH_INPUT_FILE) {
  return [
    tool({
      name: "collect_research",
      description: "Read the configured research inbox for this digest run.",
      inputSchema: {},
      execute: () => ({ items: readResearchItems(inputFile) })
    }),
    tool({
      name: "save_analysis",
      description: "Persist the analyst's findings so the digest agent can retrieve them.",
      inputSchema: { analysis: "string", runId: "string" },
      execute: async ({ analysis, runId }) => {
        const record = await memoryStore.put({
          content: analysis,
          tags: ["research-analysis", runId],
          scope: "workspace",
          workspaceId: "night-shift-agents",
          kind: "observation",
          importance: 0.8,
          metadata: { runId }
        }, { deduplicate: true });
        return { recordId: record.id };
      }
    }),
    tool({
      name: "recall_analysis",
      description: "Retrieve this run's persisted analyst findings for the digest agent.",
      inputSchema: { runId: "string", fallbackAnalysis: "string" },
      execute: async ({ runId, fallbackAnalysis }) => {
        const records = await memoryStore.list();
        const analysis = records.find((record) =>
          record.kind === "observation" &&
          record.tags.includes("research-analysis") &&
          record.metadata?.runId === runId
        );
        return { analysis: analysis?.content || fallbackAnalysis };
      }
    })
  ];
}

export function createWorkflow(analystModel, synthesizerModel) {
  return defineWorkflow({
    id: "nightly-research-digest",
    name: "Nightly research triage and digest",
    steps: [
      inputStep(),
      toolStep("collect_research", "collect_research", { arguments: {} }),
      agentStep("research_analyst", { ...ANALYST_SPEC, model: analystModel.id }, {
        input: "{{nodes.collect_research.content.items}}"
      }),
      toolStep("save_analysis", "save_analysis", {
        arguments: {
          analysis: "{{nodes.research_analyst.content}}",
          runId: "{{input.runId}}"
        }
      }),
      toolStep("recall_analysis", "recall_analysis", {
        arguments: {
          runId: "{{input.runId}}",
          fallbackAnalysis: "{{nodes.research_analyst.content}}"
        }
      }),
      agentStep("digest_synthesizer", { ...SYNTHESIZER_SPEC, model: synthesizerModel.id }, {
        input: "{{nodes.recall_analysis.content.analysis}}"
      }),
      outputStep("final_output", { inputFrom: "nodes.digest_synthesizer.content" })
    ]
  }).workflow;
}

export function createRunner(memoryStore, analystModel, synthesizerModel, logger, options = {}) {
  const tools = new ToolRegistry();
  for (const definition of createTools(memoryStore, options.inputFile || RESEARCH_INPUT_FILE)) {
    tools.register(definition);
  }
  const providers = new ProviderRegistry().register(analystModel);
  if (synthesizerModel.id !== analystModel.id) {
    providers.register(synthesizerModel);
  }
  const runtime = new OmegaRuntime({ tools, providers });
  const saveCheckpoint = checkpointSaver(
    options.checkpointDir || CHECKPOINTS_DIR,
    logger,
    options.initialCompletedNodeIds || []
  );
  return new AgentWorkflowRunner({
    runtime,
    agents: [
      { ...ANALYST_SPEC, model: analystModel.id },
      { ...SYNTHESIZER_SPEC, model: synthesizerModel.id }
    ],
    onEvent: options.onEvent || saveCheckpoint
  });
}

export { InMemoryMemoryStore };
