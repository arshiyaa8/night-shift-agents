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
import { checkpointSaver } from "./checkpoint.mjs";
import { parseClassification } from "./github.mjs";

export const CLASSIFIER_SPEC = {
  id: "issue-classifier",
  name: "GitHub Issue Classifier",
  instructions: [
    "Classify this open GitHub issue with exactly one label: bug, feature, question, or docs.",
    "Return only a JSON object with fields label and explanation.",
    "The explanation must be one short sentence grounded in the issue text.",
    "Use docs for documentation requests; question for requests for help; feature for desired new behavior; bug for defects."
  ].join(" "),
  tools: []
};

export const COMMENTER_SPEC = {
  id: "label-commenter",
  name: "Triage Comment Writer",
  instructions: "Write one short, polite GitHub issue comment explaining why the supplied triage label fits. Do not invent facts or change the label.",
  tools: []
};

export function createIssueTools(github) {
  const applyLabel = tool({
    name: "apply_issue_label",
    description: "Apply the classifier's approved category label to the GitHub issue.",
    inputSchema: { issueNumber: "number", classification: "string" },
    execute: async ({ issueNumber, classification }) => {
      const { label, explanation } = parseClassification(classification);
      await github.addTriageLabel(issueNumber, label);
      return { label, explanation };
    }
  });
  const postComment = tool({
    name: "post_issue_comment",
    description: "Post the second agent's short explanation as an idempotent GitHub issue comment.",
    inputSchema: { issueNumber: "number", label: "string", comment: "string" },
    execute: ({ issueNumber, label, comment }) => {
      const explanation = comment.trim();
      if (!explanation || explanation.length > 1000) {
        throw new Error("The comment agent must return 1-1000 characters.");
      }
      return github.addTriageComment(issueNumber, label, explanation);
    }
  });
  return [applyLabel, postComment];
}

export function createIssueWorkflow(model, github) {
  const classifier = { ...CLASSIFIER_SPEC, model: model.id };
  const commenter = { ...COMMENTER_SPEC, model: model.id };
  const [applyLabel, postComment] = createIssueTools(github);
  return defineWorkflow({
    id: "github-issue-triage",
    name: "GitHub issue triage",
    steps: [
      inputStep(),
      agentStep("classify_issue", classifier, { input: "{{input.issueText}}" }),
      toolStep("apply_label", applyLabel, {
        arguments: {
          issueNumber: "{{input.issue.number}}",
          classification: "{{nodes.classify_issue.content}}"
        }
      }),
      agentStep("explain_label", commenter, {
        input:
          "Issue #{{input.issue.number}}: {{input.issue.title}}\n" +
          "URL: {{input.issue.html_url}}\n" +
          "Approved label: {{nodes.apply_label.content.label}}\n" +
          "Reason: {{nodes.apply_label.content.explanation}}\n" +
          "Write a short comment explaining this label."
      }),
      toolStep("post_comment", postComment, {
        arguments: {
          issueNumber: "{{input.issue.number}}",
          label: "{{nodes.apply_label.content.label}}",
          comment: "{{nodes.explain_label.content}}"
        }
      }),
      outputStep("triage_result", { inputFrom: "nodes.post_comment.content" })
    ]
  }).workflow;
}

export function createRunner(model, github, logger, options = {}) {
  const tools = new ToolRegistry();
  for (const definition of createIssueTools(github)) {
    tools.register(definition);
  }
  const runtime = new OmegaRuntime({
    tools,
    providers: new ProviderRegistry().register(model)
  });
  return new AgentWorkflowRunner({
    runtime,
    agents: [
      { ...CLASSIFIER_SPEC, model: model.id },
      { ...COMMENTER_SPEC, model: model.id }
    ],
    onEvent: checkpointSaver(
      options.checkpointDir,
      logger,
      options.initialCompletedNodeIds || []
    )
  });
}
