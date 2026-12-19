# Night Shift Agents

Two Gemini-backed Omega agents triage new open issues in a GitHub repository:

1. **GitHub Issue Classifier** reads the issue and applies exactly one label: `bug`, `feature`, `question`, or `docs`.
2. **Triage Comment Writer** posts a short comment explaining the selected label.

The workflow handles one issue at a time. Omega saves an atomic checkpoint after every workflow step, including every issue. On restart, completed steps are retained and an interrupted issue resumes from its last checkpoint. A comment marker prevents duplicate comments if a process stops after GitHub accepted a comment but before Omega saved the next checkpoint.

## Setup

Requires Node.js 22.18 or newer.

```powershell
npm install
Copy-Item .env.example .env
```

Set these values in `.env`:

- `GITHUB_REPOSITORY`: target repository in `owner/repository` format.
- `GITHUB_TOKEN`: fine-grained GitHub token with **Issues: read and write** permission for the target repository. The token is used to list issues, create/apply category labels, and post comments.
- `GOOGLE_API_KEY`: Google AI Studio API key. Both agents use Gemini 3.5 Flash Lite through Omega's `google:gemini-3.5-flash-lite` provider. No scripted-model fallback is used.

Never commit `.env` or paste credentials into source files.

## Run

```powershell
npm start             # Poll once and triage all new open issues found
npm run resume        # Resume an interrupted issue, then poll once
npm run night-shift   # Run a six-hour shift, polling every 15 minutes
npm run report        # Generate a report from the latest completed shift logs
npm run report -- night-shift-<shift-id> # Generate a report for a specific shift
npm test              # Run unit, checkpoint, and GitHub API mock tests
npm run lint          # ESLint with SonarJS rules
npm run check         # Tests and lint
```

`npm run night-shift` checks immediately, then checks again every 15 minutes until the six-hour shift ends. Its shift window is saved in `data/night-shift.json`; restarting before it ends continues that window. Issues already triaged by this project are recorded in `data/processed-issues.json`. Open pull requests are excluded, and issues already carrying one of the four triage labels are left alone.

The GitHub API requires network access and a token with write permission. If an API request or model call fails, the current poll reports the error and the next night-shift poll retries without marking the issue complete.

## Recovery and run logs

- Checkpoints and history: `checkpoints/checkpoint.json` and `checkpoints/checkpoints.jsonl`.
- Runtime state: `data/` (ignored by Git).
- Timestamped JSONL run logs: `runs/`.
- A byte-for-byte copy of each run log: `logs/`. This folder is Git-tracked by design; review issue-related log contents before committing generated logs.
- Markdown morning reports: `reports/`. A report is generated automatically when a night shift completes; `npm run report` can regenerate one from existing logs without rerunning issue triage.
- If an issue was interrupted, restart with `npm run resume` or `npm run night-shift`. The run log records `stopped at <time>, resumed from issue N`.

The runtime saves checkpoints after individual steps as well as after each completed issue, so a restart can continue mid-issue. Applying an existing label is safe to repeat; the comment marker makes posting the explanatory comment idempotent.

## Quality checks

SonarCloud main-branch quality gate: [Passed](https://sonarcloud.io/project/overview?id=arshiyaa8_night-shift-agents).
