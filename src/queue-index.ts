/**
 * Read-only adapter for TaskNotes versions whose list operation opens every
 * markdown file. Obsidian supplies candidate filenames, never executable code.
 * The installed helper still parses the live bytes and validates approval.
 */
export const indexedQueueRead = String.raw`
import json, sys
from pathlib import Path
sys.path.insert(0, str(Path(sys.argv[1]).parent))
import work_queue as queue

base = Path(sys.argv[2])
root = queue.create_task.key_path("output.tasks", base)
logs = queue.create_task.key_path("company.schedule-runs", base) / "logs"
index = json.load(sys.stdin)
if not root.is_dir() or root.resolve() != (base / index["folder"]).resolve():
    print(json.dumps(dict(ok=False, error="Check the configured TaskNotes folder against the runner.")))
    sys.exit()

stats = queue.telemetry(logs)
warnings = []
items = []
try:
    policy = queue.change(root, dict(action="preferences"))["fields"]
    stats.update(limit=policy["limit"], paused=policy["paused"])
except (OSError, ValueError, queue.Hold):
    policy = None
    stats.update(paused=True, stale=True)
    warnings.append("queue settings. Dispatch is blocked until repaired")

for filename in index["files"]:
    if Path(filename).name != filename or not filename.endswith(".md"):
        continue
    path = root / filename
    try:
        if path.is_symlink() or not path.is_file():
            continue
        item = queue.view(path, path.read_bytes())
        if item["phase"] in ("Queued", "In progress"):
            item["notice"] = stats["notices"].get(path.stem, "")
        items.append(item)
    except (OSError, ValueError, queue.Hold, TypeError, KeyError):
        warnings.append(filename)

print(json.dumps(dict(ok=True, result=dict(items=items, stats=stats,
    settings=policy, warnings=warnings, ceiling=queue.coord.LIMIT))))
`;
