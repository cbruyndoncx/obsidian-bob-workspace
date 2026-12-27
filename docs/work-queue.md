# Work Queue

## Start with a draft

Open **Planner → Work Queue → New assignment**. State the outcome, paste only fictional or approved public text, and describe success. Choose Codex, Claude Code or Gemini / AGY and optionally select one or both other agents for independent review. Each sees the same draft. Choose a priority and earliest date. Advanced verification accepts up to eight exact phrases, one per line. The default is “Internal draft”.

**Save draft** writes an open TaskNote. Inspect the saved wording, the lead and reviewers, prerequisites, estimated calls and remaining capacity. Edit the draft if needed. Only check consent and choose **Approve and queue** when the material may go to every selected provider. The scheduler checks every 15 minutes. A scheduled date does not guarantee a start time. Agents produce internal text only. They cannot browse the vault, execute commands, send, publish or take business actions through this workflow.

For personal work keep **Myself** in New Task. Choosing **AI agent** opens a blank assignment without copying personal fields. For an existing eligible task use **Delegate a task** on Worklists, the TaskNotes row menu or the task detail button. The helper links a new draft using the original filename. It checks eligibility again when saving. The original task, owner, dependencies and acceptance criteria remain intact. Inspect the output and decide separately whether the business task is complete. There is no separate owner acceptance operation in this helper.

## Review and hand off

Select up to three prerequisites with independent reviewers. For example, have Claude prepare an analysis and Gemini review it. Select that assignment as a prerequisite for a Codex handoff. Approval authorizes the named sources, including future verified results. To inspect the exact text first, wait for completion and inspect the saved evidence before approving the next assignment. The coordinator checks the completed note, saved result, reviews and verification records at execution. A completed label alone is insufficient.

Use **Needs You** to inspect the outcome, review evidence, runner feedback and dependent work. Resolve missing or changed inputs at the source. Never assume an uncertain call failed. Check the agent's history before preparing a corrected retry. A retry is a separate linked draft requiring fresh approval. Pause a queued item to prevent pickup. Resume requires consent again. Global pause affects new pickups only. Turning off plugin access does not stop the scheduler.

Drafts and Awaiting approval overlap. Ready estimates which queued tasks fit the latest reported capacity. The coordinator makes the final decision. In progress reflects the note. Processing requires recent worker evidence. Calls left uses scheduler reservations, including attempts. The helper reports no per-item totals. Missing or overdue checks make capacity unknown. Refresh after a scheduler check or after changing settings. Visible boards also refresh every five minutes and after relevant note changes.

## Setup and upgrades

The three plugin files are sufficient for read-only access. Planner workspaces with Worklists or TaskNotes gain the route at runtime. Existing placement wins. No template reapplication or workspace rewrite is needed. The route is `planner.work-queue`, can be pinned or hidden, and respects Planner visibility. **Settings → BOB Workspace → Planner** controls the Home summary through portable `settings.showQueueSummary` (default true). Existing Home widgets remain intact.

For writes, use an existing trusted TaskNotes installation with its coordinator, context-pack and personal-backlog dependencies. Set the vault-relative helper path in Planner settings before enabling local access. The default is `00-CORE/Agents/skills/tasknotes/scripts/work_queue.py`. This authorizes local code execution from the vault. Only enable it where you trust the scripts, dependencies and contributors. Permission is local to the device and absolute vault path. Re-enable after moving a vault. Mobile remains read-only.

Linux and macOS need Python 3.11+ with PyYAML on the desktop application's PATH, or uv with the required environment available offline. Windows uses the default WSL distribution, wslpath and those Linux dependencies. The scheduler needs its own configured subscription clients. The plugin never launches a client or probes login status. Check the scheduler and client sign-ins if no recent checks or agent failures appear. The configured Planner task folder must agree with the runner's output.tasks location for delegation.

Use the same settings panel to set the default team, pause pickup or choose 1–10 calls per day. Defaults apply to new work. The coordinator stores policy in the task folder's .work-queue.json. No other quota or policy store is used.

## Integration and recovery

The native view and settings call src/work-queue-ui.ts. The typed adapter in src/work-queue.ts uses execFile with shell disabled and sends one JSON request on stdin to work_queue.py with the vault root as an argument. Supported operations are list, preferences, settings, create, edit, retry, pause, approve and resume. Responses contain ok and result or error. The helper resolves output.tasks and company.schedule-runs through context-pack. Concurrent reads share an in-flight promise. Obsidian’s metadata cache supplies a read-only first view and a shortlist of coordinated filenames. The bundled queue-index.ts adapter passes that list through standard input and calls the installed helper’s view, telemetry and preferences functions. This avoids opening unrelated TaskNotes across WSL. Only the live helper response enables actions. During indexing, refresh once Obsidian has cached new notes. The standalone list operation remains unchanged.

Mutations of existing records carry the helper's version. Approval and resume also require explicit confirmation. A stale record must be reopened. The runner binds the filename, id, team, instructions, dependencies, attempt policy and date. Title and priority alone are outside that binding. Priority is scheduling metadata. Avoid external edits to approved notes. For a changed assignment, check the hold before preparing replacement work. After a lost response check the TaskNote before retrying. The plugin never repeats a write automatically.

Run npm run check from a checkout with npm ci. Set BOB_TEST_SKILLS to a trusted skills directory to include the real helper contract test against temporary copies. No scheduler is required. Keep the standalone queue during rollout. Back up the installed plugin and configuration, exit Obsidian, replace only main.js, manifest.json and styles.css, and restart. Restore those files from backup to roll back. TaskNotes and approved scheduled work survive plugin rollback.
