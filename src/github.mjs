const API_ROOT = "https://api.github.com";
const API_VERSION = "2022-11-28";
const TRIAGE_LABELS = {
  bug: { color: "d73a4a", description: "An issue reporting a defect or unexpected behavior." },
  feature: { color: "a2eeef", description: "A request for new or improved functionality." },
  question: { color: "d876e3", description: "A question or request for help." },
  docs: { color: "0075ca", description: "A documentation issue or improvement." }
};

function readRepository(value) {
  const [owner, repository, extra] = (value || "").split("/");
  if (!owner || !repository || extra) {
    throw new Error("GITHUB_REPOSITORY must be set as owner/repository in .env.");
  }
  return { owner, repository };
}

export function createGithubClient({
  repository = process.env.GITHUB_REPOSITORY,
  token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN,
  fetchImpl = globalThis.fetch
} = {}) {
  const { owner, repository: repo } = readRepository(repository);
  if (!token) {
    throw new Error("GITHUB_TOKEN is required to label issues and post comments.");
  }
  if (typeof fetchImpl !== "function") {
    throw new Error("A fetch implementation is required for the GitHub API.");
  }

  async function request(path, options = {}) {
    const response = await fetchImpl(`${API_ROOT}/repos/${owner}/${repo}${path}`, {
      ...options,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${token}`,
        "X-GitHub-Api-Version": API_VERSION,
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...options.headers
      }
    });
    const text = await response.text();
    if (!response.ok) {
      throw new Error(`GitHub API ${options.method || "GET"} ${path} failed with HTTP ${response.status}: ${text}`);
    }
    return text ? JSON.parse(text) : null;
  }

  async function listAll(path) {
    const records = [];
    for (let page = 1; ; page += 1) {
      const separator = path.includes("?") ? "&" : "?";
      const batch = await request(`${path}${separator}per_page=100&page=${page}`);
      records.push(...batch);
      if (batch.length < 100) {
        return records;
      }
    }
  }

  return {
    async listOpenIssues() {
      const issues = await listAll("/issues?state=open&sort=created&direction=asc");
      return issues.filter((issue) => !issue.pull_request);
    },

    async addTriageLabel(issueNumber, labelName) {
      const label = TRIAGE_LABELS[labelName];
      if (!label) {
        throw new Error(`Unsupported triage label: ${labelName}`);
      }
      const existing = await listAll("/labels");
      if (!existing.some((entry) => entry.name.toLowerCase() === labelName)) {
        try {
          await request("/labels", {
            method: "POST",
            body: JSON.stringify({ name: labelName, ...label })
          });
        } catch (error) {
          if (!String(error.message).includes("HTTP 422")) {
            throw error;
          }
        }
      }
      await request(`/issues/${issueNumber}/labels`, {
        method: "POST",
        body: JSON.stringify({ labels: [labelName] })
      });
    },

    async addTriageComment(issueNumber, labelName, explanation) {
      const marker = `<!-- night-shift-triage:${issueNumber} -->`;
      const comments = await listAll(`/issues/${issueNumber}/comments`);
      if (comments.some((comment) => comment.body?.includes(marker))) {
        return { alreadyPosted: true, marker };
      }
      const body = `${marker}\nLabeled **${labelName}**: ${explanation}`;
      await request(`/issues/${issueNumber}/comments`, {
        method: "POST",
        body: JSON.stringify({ body })
      });
      return { alreadyPosted: false, marker };
    }
  };
}

export function parseClassification(content) {
  let text = String(content).trim();
  if (text.startsWith("```")) {
    text = text.slice(text.indexOf("\n") + 1).trimEnd();
    if (text.endsWith("```")) {
      text = text.slice(0, -3).trimEnd();
    }
  }
  const classification = JSON.parse(text);
  if (!Object.hasOwn(TRIAGE_LABELS, classification.label) ||
      typeof classification.explanation !== "string" ||
      !classification.explanation.trim()) {
    throw new Error("Gemini must return JSON with a supported label and a short explanation.");
  }
  return {
    label: classification.label,
    explanation: classification.explanation.trim().slice(0, 400)
  };
}

export function hasTriageLabel(issue) {
  return issue.labels.some((label) => Object.hasOwn(TRIAGE_LABELS, label.name.toLowerCase()));
}

export const TRIAGE_LABEL_NAMES = Object.freeze(Object.keys(TRIAGE_LABELS));
