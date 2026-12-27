import { indexedQueueRead } from './queue-index';
import { App, FileSystemAdapter, Platform, TFile, TFolder } from 'obsidian';
import { loadContextPack, resolveContextKeys } from './context-pack';
import { entityFolder } from './settings';

/** JSON protocol of TaskNotes work_queue.py. No worker or scheduler command is exposed. */
export interface Fields {
  title: string;
  outcome: string;
  scope: string;
  done: string;
  phrases: string[];
  agent: string;
  reviewers: string[];
  priority: string;
  scheduled: string;
  parents: string[];
  linkedTask?: string;
}

export interface QueueItem extends Fields {
  name: string;
  version: string;
  phase: string;
  completed: string;
  evidence: string;
  issue: string;
  editable: boolean;
  origin: string[];
  notice?: string;
  path?: string;
  project?: string;
  modified?: number;
}

export interface Policy {
  limit: number;
  paused: boolean;
  agent: string;
  reviewers: string[];
}
export interface Preferences { fields: Policy; version: string; ceiling: number }
export interface QueueData {
  stats: {
    today: string;
    limit: number;
    used: number | null;
    last: string | null;
    stale: boolean;
    paused: boolean;
    workers: string[];
    notices: Record<string, string>;
    reportedLimit?: number;
  };
  items: QueueItem[];
  warnings: string[];
  settings: Policy | null;
  ceiling: number;
  unavailable?: string;
}

type QueueRequest =
  | { action: 'list' | 'preferences' }
  | { action: 'settings'; version: string; fields: Policy }
  | { action: 'create'; fields: Fields }
  | { action: 'edit' | 'retry'; name: string; version: string; fields: Fields }
  | { action: 'pause' | 'resume' | 'approve'; name: string; version: string; confirmed?: boolean };

function root(app: App): string {
  return Platform.isDesktopApp && app.vault.adapter instanceof FileSystemAdapter
    ? app.vault.adapter.getBasePath() : '';
}

// Permission to execute the vault's Python code belongs to this device and vault,
// never to synced workspace.json, templates, TaskNotes, or the runner's policy.
function trustKey(app: App): string { return 'bob-workspace:queue:' + root(app); }
function trustedPath(app: App): string {
  try { return root(app) && localStorage.getItem(trustKey(app)) || ''; }
  catch { return ''; }
}
export function queueEnabled(app: App): boolean { return !!trustedPath(app); }
export function queueScript(app: App): string {
  return trustedPath(app) || '00-CORE/Agents/skills/tasknotes/scripts/work_queue.py';
}
export function setQueueEnabled(app: App, enabled: boolean, script = queueScript(app)): void {
  if (!enabled) { localStorage.removeItem(trustKey(app)); return; }
  if (!root(app)) throw new Error('Requires a local desktop vault.');
  if (!script.endsWith('/work_queue.py') || /[:\\\x00-\x1f]/.test(script) ||
      script.split('/').some(part => !part || part === '.' || part === '..')) {
    throw new Error('Choose a vault-relative path to work_queue.py.');
  }
  localStorage.setItem(trustKey(app), script);
}

const uncertain = 'The queue response was lost. Refresh and check the task before trying again.';
function run(binary: string, args: string[], input: string, cwd: string): Promise<string> {
  const { execFile } = require('child_process') as typeof import('child_process');
  return new Promise((resolve, reject) => {
    const child = execFile(binary, args, {
      cwd, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 12000000, encoding: 'utf8',
    }, (error, stdout, stderr) => {
      if (!error) return resolve(stdout);
      const missing = error.code === 'ENOENT' || /ModuleNotFoundError|ImportError|not found|No such file/i.test(stderr);
      reject(new Error(missing
        ? 'Check Python 3.11+, PyYAML, TaskNotes, context-pack and personal-backlog. Windows needs WSL.'
        : uncertain));
    });
    child.stdin.on('error', () => { /* execFile reports early termination. */ });
    child.stdin.end(input);
  });
}

async function invoke<T>(app: App, payload: QueueRequest, index?: {folder: string; files: string[]}): Promise<T> {
  const script = trustedPath(app);
  if (!script) throw new Error(Platform.isDesktopApp
    ? 'Read only. Enable the trusted TaskNotes helper in BOB Workspace settings.'
    : 'Read only. Manage assignments in desktop Obsidian.');
  if (!await app.vault.adapter.exists(script)) throw new Error('TaskNotes helper missing. Check its location in settings.');
  const base = root(app);
  const win = process.platform === 'win32';
  const wsl = process.env.SystemRoot + '\\System32\\wsl.exe';
  const vault = win ? (await run(wsl, ['--exec', 'wslpath', '-a', '-u', base], '', base)).trim() : base;
  if (!vault.startsWith('/') || /[\r\n\0]/.test(vault)) throw new Error('Cannot resolve the local vault path.');
  const execute = (bin: string, args: string[], input: string) => win
    ? run(wsl, ['--exec', bin, ...args], input, base)
    : run(bin, args, input, base);
  const args = [vault + '/' + script, '--vault', vault];
  // Probe only. Never retry a mutation after a timeout, import error or lost response.
  let python = true;
  try { await execute('python3', ['-B', '-P', '-c', 'import sys,yaml;sys.exit(sys.version_info < (3,11))'], ''); }
  catch { python = false; }
  if (payload.action === 'create' && payload.fields.linkedTask) {
    // The helper accepts only a basename. Compare its *actual* context-pack
    // resolution to Planner before passing the link, even with CONTEXT_PACK set.
    const check = [
      'import pathlib,sys',
      'sys.path.insert(0,str(pathlib.Path(sys.argv[1]).parent))',
      'from create_task import key_path',
      'base=pathlib.Path(sys.argv[2])',
      'print(key_path("output.tasks",base).resolve().relative_to(base.resolve()).as_posix())',
    ].join('\n');
    const probe = ['-B', '-P', '-X', 'utf8', '-c', check, args[0], vault];
    const actual = python ? await execute('python3', probe, '')
      : await execute('uv', ['run', '--offline', '--quiet', '--no-project', '--with', 'pyyaml>=6.0',
        '--python', '>=3.11', 'python', ...probe], '');
    if (actual.trim() !== entityFolder('task')) throw new Error('Planner and the runner use different task folders.');
  }
  if (trustedPath(app) !== script) throw new Error('Helper settings changed. Refresh first.');
  const input = JSON.stringify(index || payload);
  const readArgs = ['-B', '-P', '-X', 'utf8', '-c', indexedQueueRead, args[0], vault];
  const output = index
    ? python ? await execute('python3', readArgs, input)
      : await execute('uv', ['run', '--offline', '--quiet', '--no-project', '--with', 'pyyaml>=6.0',
        '--python', '>=3.11', 'python', ...readArgs], input)
    : python
    ? await execute('python3', ['-B', '-X', 'utf8', ...args], input)
    : await execute('uv', ['run', '--offline', '--quiet', '--script', ...args], input);
  let reply: { ok: boolean; result: T; error?: string };
  try { reply = JSON.parse(output); } catch { throw new Error(uncertain); }
  if (reply?.ok !== true || !reply.result) throw new Error(reply?.error || uncertain);
  return reply.result;
}

function strings(value: unknown): string[] { return Array.isArray(value) ? value.map(String) : []; }

function cachedItem(meta: import('obsidian').FrontMatterCache | undefined, file: TFile): QueueItem | null {
  if (meta?.type !== 'task' || !strings(meta.tags).includes('coordinated-run')) return null;
  // Cached metadata cannot prove approval, pickup, or a verification receipt.
  const phases = new Map([['open', 'Draft'], ['next', 'Awaiting check'], ['done', 'Completed'],
    ['in-progress', 'In progress'], ['awaiting-input', 'Needs review'], ['cancelled', 'Cancelled']]);
  return {
    name: file.basename, path: file.path, modified: file.stat.mtime, version: '', editable: false,
    title: String(meta.title || file.basename), project: String(meta.project || meta.projects || ''),
    phase: strings(meta.tags).includes('queue-paused') ? 'Paused' : phases.get(meta.status) || 'Check note',
    agent: String(meta.agent || ''), reviewers: strings(meta.reviewers), priority: String(meta.priority || ''),
    scheduled: String(meta.scheduled || ''), completed: String(meta.completedDate || ''),
    parents: strings(meta.blockedBy).map(x => x.replace(/^\[\[|\]\]$/g, '')), origin: strings(meta.related),
    issue: String(meta.awaiting || ''), evidence: '', outcome: '', scope: '', done: '', phrases: [],
  };
}

// Same metadata source as Today, restricted to the runner's direct children.
export function queuePreview(app: App, folderPath = entityFolder('task')): QueueData {
  const folder = app.vault.getAbstractFileByPath(folderPath);
  const items: QueueItem[] = [];
  let indexing = false;
  if (folder instanceof TFolder) for (const file of folder.children) {
    if (!(file instanceof TFile) || file.extension !== 'md') continue;
    const cache = app.metadataCache.getFileCache(file);
    if (!cache) { indexing = true; continue; }
    const item = cachedItem(cache.frontmatter, file);
    if (item) items.push(item);
  }
  const now = new Date();
  const today = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  return {
    unavailable: 'Checking runner and assignment details…',
    items, settings: null, ceiling: 10, warnings: !folder ? ['TaskNotes folder unavailable.'] :
      indexing ? ['all tasks while Obsidian is indexing. Refresh after indexing.'] : [],
    stats: { today, stale: true, used: null, limit: 0, last: null, workers: [], notices: {}, paused: false },
  };
}

async function list(app: App): Promise<QueueData> {
  const context = await loadContextPack(app);
  const folder = resolveContextKeys('{output.tasks}', context) || entityFolder('task');
  const preview = queuePreview(app, folder);
  try {
    const byName = new Map(preview.items.map(item => [item.name, item]));
    const data = await invoke<QueueData>(app, { action: 'list' }, {
      folder, files: preview.items.map(item => item.name + '.md'),
    });
    if (!Array.isArray(data.items) || !data.stats || !Array.isArray(data.warnings)) throw new Error('Update the TaskNotes helper.');
    data.warnings.push(...preview.warnings);
    for (const item of data.items) {
      const cached = byName.get(item.name);
      if (cached) Object.assign(item, { path: cached.path, modified: cached.modified, project: cached.project });
    }
    return data;
  } catch (error) {
    preview.unavailable = error instanceof Error ? error.message : 'Local helper unavailable.';
    return preview;
  }
}

// Share simultaneous dashboard reads. Never reuse a snapshot across writes.
const reads = new WeakMap<App, Promise<QueueData>>();
export function request<T>(app: App, payload: QueueRequest): Promise<T> {
  if (payload.action === 'preferences') return invoke<T>(app, payload);
  if (payload.action !== 'list') {
    reads.delete(app);
    return invoke<T>(app, payload).finally(() => reads.delete(app));
  }
  let pending = reads.get(app);
  if (!pending) {
    pending = list(app).finally(() => { if (reads.get(app) === pending) reads.delete(app); });
    reads.set(app, pending);
  }
  return pending as Promise<T>;
}

/** linkedTask accepts a basename only. Never delegate a namesake from another folder. */
export async function delegationReady(app: App, folder: string): Promise<boolean> {
  if (!queueEnabled(app)) return false;
  try {
    const context = await loadContextPack(app);
    if (folder !== resolveContextKeys('{output.tasks}', context)) return false;
    const prefs = await request<Preferences>(app, { action: 'preferences' });
    return !!prefs.fields;
  } catch { return false; }
}
