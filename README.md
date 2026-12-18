# Night Shift Agents

A small Omega team handles a recurring developer chore overnight: **review incoming research items, rank them by priority, and prepare a concise executive digest**. The Research Analyst triages the inbox; the Digest Synthesizer reads the analyst's persisted findings and writes the report. The initial inbox is a local JSON file so the project runs without credentials or network access.

## Setup

Requires Node.js 22.18 or newer.

```sh
npm install
```

Optionally copy `.env.example` to `.env` (PowerShell: `Copy-Item .env.example .env`).

Edit `inputs/research-items.json` with the items for your run. The file must contain an `items` array; each entry needs `id`, `title`, `summary`, `category`, `priority` (`high`, `medium`, or `low`), and `source`.

The default scripted models run offline. To use a live model, set `OMEGA_LIVE_MODEL` in `.env` to a provider spec such as `openai:gpt-4o-mini`, and set the matching provider API key. Live requests are billed by the chosen provider.

## Run and schedule

```sh
npm start             # Start a digest, or continue an unfinished checkpoint
npm run resume        # Resume the saved unfinished checkpoint explicitly
npm run tick          # Run the daily job when it is due
npm run demo:crash    # Stop a child process after a checkpoint, then restart/resume
npm test              # Run the checkpoint recovery and schedule tests
npm run lint          # ESLint with SonarJS rules
npm run check         # Tests and lint
```

`npm run tick` is intended to be called by a host scheduler (for example, Windows Task Scheduler once per day). The schedule state is stored in `data/schedule.json` and advances only after a successful run. The first tick initializes the schedule clock; `npm start` can be used to run immediately.

## Durability and logs

- Omega writes a complete checkpoint after each workflow superstep to `checkpoints/checkpoint.json` using a temporary file and atomic rename. Restarting with `npm start` or `npm run resume` calls `AgentWorkflowRunner.resume()` and skips already completed steps.
- The analyst's findings are shared through Omega Memory during a run. Their full output is also in the workflow checkpoint, so a restarted process can continue even though the in-memory store is recreated.
- Each run appends timestamped JSONL events—including completed steps, checkpoints, and final status—to its own file under `runs/`. Checkpoint history is kept in `checkpoints/checkpoints.jsonl`.
- Runtime state and logs are ignored by Git. Back them up if they must survive machine or disk loss.

## SonarQube

`sonar-project.properties` configures the SonarQube project and sources. `npm run lint` applies the SonarJS ESLint rules locally; `npm run check` runs those rules and the recovery tests. Publishing an actual SonarQube/SonarCloud quality-gate result additionally requires a configured scanner, server/project, and credentials in CI.
