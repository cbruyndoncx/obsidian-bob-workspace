const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { buildSync } = require('esbuild');
const vm = require('node:vm');

const code = buildSync({
  entryPoints: [path.join(__dirname, '../src/work-queue.ts')],
  bundle:true, external:['obsidian','./settings','./context-pack'], write: false, format: 'cjs', platform: 'node',
}).outputFiles[0].text;

class TFolder { constructor() { this.path = 'Tasks'; this.children = []; } }
class TFile {
  constructor() {
    this.path = 'Tasks/test.md';
    this.extension = 'md';
    this.basename = 'test';
    this.stat = { mtime: 123 };
  }
}
class FileSystemAdapter {
  constructor(base) { this.base = base; }
  getBasePath() { return this.base; }
  async exists(script) { return fs.existsSync(path.join(this.base, script)); }
}
function fixture(base, platform, child) {
  const local = new Map();
  const folder = new TFolder();
  const file = new TFile();
  const tasksPath = '00-CORE/TaskNotes/Tasks';
  folder.path = tasksPath;
  folder.children.push(file);
  const app = {
    metadataCache: { getFileCache: f => f.manual ? { frontmatter:{type:'task',tags:[]} } : ({ frontmatter: {
      type: 'task', title: 'Test', tags: ['coordinated-run'], status: 'next', agent: 'codex',
    } }) },
    vault: {
      adapter: new FileSystemAdapter(base),
      getAbstractFileByPath: p => p === tasksPath ? folder : p === file.path ? file : null,
    },
  };
  const module = {};
  vm.runInNewContext(code, {
    module, process: { platform, env: process.env },
    localStorage: { getItem: k => local.get(k), setItem: (k,v) => local.set(k,v), removeItem: k => local.delete(k) },
    require(name) {
      if (name === 'obsidian') return { TFile, TFolder, FileSystemAdapter, Platform: { isDesktopApp: platform !== 'mobile' } };
      if (name === './context-pack') return { loadContextPack: async () => ({}), resolveContextKeys: () => tasksPath };
      if (name === './settings') return { entityFolder: () => '00-CORE/TaskNotes/Tasks' };
      if (name === 'child_process' && child) return child;
      throw new Error('Unexpected import: ' + name);
    },
  });
  return { ...module.exports, app };
}

async function testBridge(base) {
  const mobile = fixture(base, 'mobile');
  const data = await mobile.request(mobile.app, { action: 'list' });
  assert.match(data.unavailable, /desktop/);
  assert.equal(data.items[0].title, 'Test');
  assert.equal(data.items[0].editable, false);
  assert.equal(data.stats.stale, true);
  assert.equal(data.stats.used, null);
  assert.throws(() => mobile.setQueueEnabled(mobile.app, true), /desktop/);
  await assert.rejects(mobile.request(mobile.app, { action: 'approve' }), /desktop/);

  const calls = [];
  let lost = false;
  const win = fixture(base, 'win32', {
    execFile(bin, args, options, done) {
      assert.equal(options.shell, false);
      assert.equal(args[0], '--exec');
      return { stdin: { on() {}, end(input) {
        calls.push({ bin, args, input });
        if (args[1] === 'wslpath') return done(null, '/mnt/d/test vault\n');
        if (args.includes('-c') && !input) return done(null, '');
        if (lost) return done(new Error('timeout'), '', '');
        done(null, JSON.stringify({ ok: true, result: { items: [], stats: {}, warnings: [] } }));
      } } };
    },
  });
  const app = win.app;
  assert.throws(() => win.setQueueEnabled(app, true, '../work_queue.py'), /vault-relative/);
  assert.match((await win.request(app, { action: 'list' })).unavailable, /Enable/);
  win.setQueueEnabled(app, true);
  assert.match((await win.request(app, { action: 'list' })).unavailable, /missing/);
  assert.equal(calls.length, 0);
  const script = path.join(base, win.queueScript(app));
  fs.mkdirSync(path.dirname(script), { recursive: true });
  fs.writeFileSync(script, '');
  const folder = app.vault.getAbstractFileByPath('00-CORE/TaskNotes/Tasks');
  for (let i=0;i<1100;i++) folder.children.push(Object.assign(new TFile(),{manual:true,basename:'personal_'+i}));
  assert.equal(win.queuePreview(app).items.length,1);
  const first = win.request(app, { action: 'list' });
  assert.equal(first, win.request(app, { action: 'list' }));
  assert.equal((await first).unavailable, undefined);
  assert.equal(calls[2].args.at(-1), '/mnt/d/test vault');
  assert.deepEqual(JSON.parse(calls[2].input).files,['test.md']);
  lost = true;
  const fields = { title: '$(unsafe); "input"' };
  await assert.rejects(win.request(app, { action: 'create', fields }), /Refresh/);
  assert.equal(calls.filter(c => c.input.includes('create')).length, 1);
  assert.equal(JSON.parse(calls.at(-1).input).fields.title, fields.title);
  assert.ok(calls.every(c => !c.args.join(' ').includes('unsafe')));
  win.setQueueEnabled(app, false);
  await assert.rejects(win.request(app, { action: 'create', fields }), /Enable/);
}

// Optional contract test. Copy only trusted script dependencies into a temporary
// vault, never pass the original vault to the helper. No scheduler is started.
async function testHelper(base, skills) {
  const scriptsRoot = path.join(base, '00-CORE/Agents/skills');
  for (const name of ['tasknotes','context-pack','personal-backlog']) {
    const dir = path.join(name, 'scripts');
    fs.cpSync(path.join(skills, dir), path.join(scriptsRoot, dir), {
      recursive: true, filter: f => fs.lstatSync(f).isDirectory() || f.endsWith('.py'),
    });
  }
  const asset = 'context-pack/assets/default-context.yaml';
  fs.mkdirSync(path.dirname(path.join(scriptsRoot,asset)), { recursive: true });
  fs.copyFileSync(path.join(skills,asset),path.join(scriptsRoot,asset));
  const tasks = path.join(base, '00-CORE/TaskNotes/Tasks');
  fs.mkdirSync(tasks,{recursive:true});
  fs.writeFileSync(path.join(base,'context.yaml'), 'extends: default\npack: default\n');
  const { request, app, setQueueEnabled } = fixture(base, 'linux', require('node:child_process'));
  setQueueEnabled(app, true);
  const send = payload => request(app, payload);
  const pref = await send({action:'preferences'});
  assert.equal(pref.ceiling,10);
  const policy = { ...pref.fields, paused:true, limit:2 };
  assert.deepEqual({ ...await send({action:'settings', version:pref.version, fields:policy}) }, policy);
  const source = path.join(tasks,'Original.md');
  const original = '---\ntype: task\nstatus: next\n---\nPrivate body\n';
  fs.writeFileSync(source,original);
  const fields = { title:'Priority review', agent:'codex', reviewers:['gemini'], linkedTask:'Original',
    scheduled:'2099-01-01', outcome:'Rank these fictional tasks.' };
  const draft = await send({action:'create',fields});
  assert.equal(draft.phase,'Draft');
  assert.equal(fs.readFileSync(source,'utf8'),original);
  assert.ok(!JSON.stringify(draft).includes('Private body'));
  const {name,version} = draft;
  await assert.rejects(send({action:'approve',name,version}),/approval/);
  await assert.rejects(send({action:'create',fields:{...fields,reviewers:['codex']}}),/distinct/);
  const edited = await send({action:'edit',name,version,fields:{...fields,outcome:'Rank two fictional options.'}});
  await assert.rejects(send({action:'approve',name,version,confirmed:true}),/changed/);
  assert.equal((await send({action:'approve',name,version:edited.version,confirmed:true})).phase,'Queued');
  app.vault.getAbstractFileByPath('00-CORE/TaskNotes/Tasks').children[0].basename = name;
  const note = path.join(tasks,name+'.md');
  fs.writeFileSync(note,fs.readFileSync(note,'utf8').replace('Rank two','Rank three'));
  assert.equal((await send({action:'list'})).items[0].phase,'Check note');
}

(async () => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(),'bob queue '));
  try {
    await testBridge(base);
    if (process.env.BOB_TEST_SKILLS) await testHelper(base,process.env.BOB_TEST_SKILLS);
    console.log("queue-service.test.js: ok", process.env.BOB_TEST_SKILLS ? "(with Python helper)" : "(mock bridge)");
  } finally { fs.rmSync(base,{recursive:true,force:true}); }
})();
