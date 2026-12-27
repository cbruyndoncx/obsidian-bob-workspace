import { App, Modal, Notice } from 'obsidian';
import { queuePreview, request, QueueItem, QueueData, Fields, Preferences } from './work-queue';
import { entityFolder } from './settings';

const clients = { codex: 'Codex', claude: 'Claude Code', gemini: 'Gemini / AGY' };
const agentLabel = (key: string) => clients[key as keyof typeof clients] || 'Unknown agent';
const restrictions = 'Internal text drafts only. Use fictional or approved public information. Agents cannot browse, open notes, run tools, publish or send messages.';
type Refresh = () => void;

function action(host: HTMLElement, label: string, run: () => unknown, primary = false) {
  const button = host.createEl('button', { text: label, cls: primary ? 'bob-btn primary' : 'bob-btn' });
  button.type = 'button';
  button.onclick = async () => {
    if (button.disabled) return;
    button.disabled = true;
    try { await run(); }
    catch (error) { new Notice(error instanceof Error ? error.message : 'Refresh before trying again.'); }
    finally { button.disabled = false; }
  };
  return button;
}

function choice(host: HTMLElement, label: string, options: Record<string,string>, value: string) {
  const select = host.createEl('label', { text: label }).createEl('select');
  for (const [key,text] of Object.entries(options)) select.createEl('option', { text, value: key });
  select.value = value;
  return select;
}

function check(host: HTMLElement, text: string, checked = false) {
  const label = host.createEl('label', { cls: 'bob-wq-check' });
  const input = label.createEl('input', { type: 'checkbox' });
  input.checked = checked;
  label.createSpan({ text });
  return input;
}

function team(host: HTMLElement, initial: Preferences['fields'], update: (calls:number) => void) {
  const lead = choice(host, 'Lead agent', clients, initial.agent);
  const group = host.createEl('fieldset');
  group.createEl('legend', { text: 'Independent reviewers' });
  const boxes = Object.entries(clients).map(([name,label]) => ({
    name, input: check(group, label, initial.reviewers.includes(name))
  }));
  function read() {
    return { agent: lead.value, reviewers: boxes.filter(b => b.input.checked).map(b => b.name) };
  }
  function sync() {
    for (const { name,input } of boxes) {
      input.disabled = name === lead.value;
      if (input.disabled) input.checked = false;
    }
    update(1 + read().reviewers.length);
  }
  lead.onchange = sync;
  for (const box of boxes) box.input.onchange = sync;
  sync();
  return read;
}

function available({stats}: QueueData) {
  return stats.stale || stats.used == null ? null : Math.max(0,stats.limit - stats.used);
}

function estimate(data: QueueData, count: number) {
  const left = available(data);
  return `${count} estimated call(s) · ${left ?? 'Unknown'} remaining today. ` +
    (count > data.stats.limit ? 'This exceeds the daily limit.' :
      left != null && count > left ? 'Insufficient capacity today.' : '');
}

function note(host: HTMLElement, text: string) {
  if (text) host.createDiv({ cls: 'bob-wq-note', text });
}

function panel(host: HTMLElement, label: string) {
  const details = host.createEl('details');
  details.createEl('summary', { text: label });
  return details;
}

// Present saved excerpts as inert text. A saved verdict is not itself a verification receipt.
function excerpts(text = '') {
  return text.replace(/^\d{4}-\d{2}-\d{2} \| [a-f0-9]{12}\s*?(?=\n|$)/, '')
    .replace(/^Verified input reference \(internal only\) REF-[a-f0-9]+$/gm, '')
    .replace(/^\*\*(claude|codex|gemini) — ([A-Z]+)\*\*$/gm,
      (_, agent: string, verdict: string) => agentLabel(agent) + ' · ' + verdict)
    .replace(/^ {4}/gm,'').trim();
}

function describe(data: QueueData, name: string) {
  const item = data.items.find(x => x.name === name);
  return item ? item.title + ' · ' + item.phase : name + ' · Missing';
}

function list(app: App) {
  return request<QueueData>(app, { action: 'list' });
}

class AssignmentModal extends Modal {
  constructor(app: App, private data: QueueData, private refresh: Refresh, private linkedTask?: string) {
    super(app);
  }

  private start(title: string) {
    this.titleEl.setText(title);
    if (this.modalEl) this.modalEl.scrollTop = 0;
    this.contentEl.empty();
    this.contentEl.addClass('bob-wq');
    return this.contentEl;
  }

  edit(item?: QueueItem, retry = false) {
    const host = this.start(retry ? 'Prepare corrected retry' : item ? 'Edit draft' : 'New assignment');
    note(host, restrictions);
    if (retry) note(host,'Check the previous attempt first. It may have finished. Saving creates a separate draft and keeps the original evidence.');
    if (this.linkedTask) note(host, 'Linked to ' + this.linkedTask + '. The original task stays unchanged. Its contents are not copied.');
    const input = (label: string, value = '', type = 'text') => {
      const field = host.createEl('label', { text: label }).createEl('input', { type });
      field.value = value;
      return field;
    };
    const area = (parent: HTMLElement, label: string, value = '') => {
      const field = parent.createEl('label', { text: label }).createEl('textarea');
      field.value = value;
      field.rows = 3;
      return field;
    };
    const title = input('Assignment title', retry ? ('Retry ' + item.title).slice(0,100) : item?.title);
    title.maxLength = 100;
    const outcome = area(host,'What should BOB deliver?',item?.outcome);
    const scope = area(host,'Approved context and source text',item?.scope);
    const done = area(host,'What does a good result look like?',item?.done.replace(/\s*Include these exact phrases in the draft\.\s*$/, ''));
    const cost = host.createDiv({cls:'bob-wq-note'});
    const readTeam = team(host, {...this.data.settings, ...(item || {})}, n => cost.setText(estimate(this.data,n)));
    const priority = choice(host,'Priority',{high:'High', normal:'Normal', low:'Low'},item?.priority || 'normal');
    const scheduled = input('Earliest execution', !retry && item?.scheduled || this.data.stats.today,'date');
    const parents = new Set(item?.parents || []);
    const picker = panel(host,'Prerequisites · ' + parents.size + ' selected');
    note(picker,'Select up to three. Only independently reviewed results verified by the runner can be used.');
    const candidates = this.data.items.filter(i => i.name !== item?.name && i.reviewers.length &&
      !['Needs review','Check note','Cancelled'].includes(i.phase)).map(i => i.name);
    for (const name of new Set([...parents,...candidates])) {
      const box = check(picker,describe(this.data,name),parents.has(name));
      box.onchange = () => {
        if (box.checked) parents.add(name);
        else parents.delete(name);
        picker.querySelector('summary').setText('Prerequisites · ' + parents.size + ' selected');
      };
    }
    const advanced = panel(host,'Advanced verification');
    const phrases = area(advanced,'Required wording, one phrase per line',item?.phrases.join('\n') || 'Internal draft');
    note(advanced,'If blank, the runner requires “Internal draft”. Each reviewer sees the same draft.');
    const controls = host.createDiv({cls:'bob-wq-row'});
    action(controls,'Cancel editing',() => this.close());
    action(controls,'Save draft',async () => {
      const fields: Fields = {
        title:title.value, outcome:outcome.value, scope:scope.value, done:done.value,
        ...readTeam(), priority:priority.value, scheduled:scheduled.value,
        parents:[...parents], phrases:phrases.value.split('\n').map(s=>s.trim()).filter(Boolean),
        ...(this.linkedTask && !item ? {linkedTask:this.linkedTask} : {})
      };
      const saved = await request<QueueItem>(this.app,{
        action:retry ? 'retry' : item ? 'edit' : 'create',name:item?.name,version:item?.version,fields
      });
      new Notice('Draft saved. Approval is still required.');
      this.refresh();
      this.review(saved);
      host.scrollTop = 0;
    },true);
    title.focus();
  }

  review(item: QueueItem) {
    const host = this.start(item.title);
    const { data } = this;
    note(host,[item.phase,item.priority + ' priority',item.scheduled && 'From ' + item.scheduled,
      item.completed && 'Completed ' + item.completed].filter(Boolean).join(' · '));
    const section = (title: string, text: string) => {
      if (!text) return;
      host.createEl('h4',{text:title});
      host.createDiv({text,cls:'bob-wq-copy'});
    };
    section('Execution plan',agentLabel(item.agent) + ' drafts → ' + (item.reviewers.length ?
      'Independent review by ' + item.reviewers.map(agentLabel).join(' and ') : 'No independent review'));
    note(host,estimate(data,1 + item.reviewers.length));
    section('Requested outcome',item.outcome);
    section('Approved context',item.scope);
    section('Acceptance criteria',item.done);
    section('Required wording',item.phrases.join(' · '));
    section('Prerequisites',item.parents.map(p=>describe(data,p)).join('\n'));
    for (const name of item.parents) {
      const source = data.items.find(i=>i.name === name);
      if (source?.evidence) panel(host,source.title + ' · Saved evidence').createDiv({text:excerpts(source.evidence),cls:'bob-wq-copy'});
    }
    section('Result and review evidence',excerpts(item.evidence));
    section('Runner feedback',item.issue || item.notice);
    if (/uncertain/i.test(item.issue || item.notice || '')) note(host,'An agent may already have completed this work. Check its history before authorizing a separate attempt.');
    section('Work depending on this',data.items.filter(i=>i.parents.includes(item.name)).map(i=>i.title).join('\n'));
    if (item.phase === 'Needs review') note(host,'Inspect the result and reviews before preparing a correction. A new approval can incur another call.');
    if (item.phase === 'Check note') note(host,'Check for changes to the task or its approval. Resolve the issue before another run.');
    if (item.phase === 'Completed') note(host,'Inspect the deliverable before accepting it. The original task remains separate.');
    const controls = host.createDiv({cls:'bob-wq-row'});
    const open = (name:string) => this.app.workspace.openLinkText((item.path?.split('/').slice(0,-1).join('/') || entityFolder('task'))+'/'+name+'.md','','tab');
    action(controls,'Open TaskNote',()=>open(item.name));
    for (const link of item.origin || []) {
      if (/^\[\[[\p{L}\p{N}_ .()-]+\]\]$/u.test(link)) action(controls,'Open original',()=>open(link.slice(2,-2)));
    }
    if (data.unavailable || !data.settings) return;
    if (item.editable) action(controls,'Edit draft',()=>this.edit(item));
    if (item.phase === 'Needs review') action(controls,'Prepare corrected retry',()=>this.edit(item,true));
    const change = async (operation:'pause'|'approve'|'resume', confirmed = false) => {
      await request(this.app,{action:operation,name:item.name,version:item.version,confirmed});
      this.close();
      new Notice(operation === 'pause' ? 'Assignment paused.' : 'Approved for scheduled pickup.');
      this.refresh();
    };
    if (item.phase === 'Queued') action(controls,'Pause',()=>change('pause'));
    if (item.editable || item.phase === 'Paused') {
      note(host,restrictions);
      if (data.stats.paused) note(host,'Global pickup is paused.');
      if (item.parents.length) note(host,'Approval selects the named assignments. Their verified results are checked and supplied at execution, even if they finish later.');
      const consent = check(host,'I approve sharing this assignment, source text and verified prerequisite results with the selected agents. All inputs are fictional or approved public text.');
      const resume = item.phase === 'Paused';
      const approve = action(host,resume ? 'Approve and resume' : 'Approve and queue',async () => {
        if (consent.checked) await change(resume ? 'resume' : 'approve',true);
      },true);
      approve.disabled = true;
      consent.onchange = () => approve.disabled = !consent.checked;
    }
  }
}

export async function newAssignment(app: App, linkedTask?: string, refresh: Refresh = () => {}) {
  try {
    const data = await list(app);
    if (data.unavailable || !data.settings) throw Error(data.unavailable || 'Check queue settings first.');
    const modal = new AssignmentModal(app,data,refresh,linkedTask);
    modal.open();
    modal.edit();
  } catch (error) { new Notice(String(error)); }
}

// These are overlapping display filters. Only the coordinator can decide eligibility.
export function queueViews(item: QueueItem, data: QueueData): string[] {
  const views = ['All'];
  const phase = item.phase;
  if (phase === 'Draft') views.push('Drafts');
  if (item.editable) views.push('Awaiting approval');
  if (phase === 'Queued') views.push('Queued');
  if (phase === 'In progress') views.push('Running');
  if (phase === 'Completed' || phase === 'Paused') views.push(phase);
  const queued = phase === 'Queued' || phase === 'In progress';
  const notice = item.notice || '';
  const waiting = queued && (/^Waiting for /i.test(notice) ||
    item.parents.some(name=>data.items.find(i=>i.name === name)?.phase !== 'Completed'));
  if (waiting) views.push('Waiting for dependencies');
  const scheduled = phase === 'Queued' && item.scheduled > data.stats.today;
  if (scheduled) views.push('Scheduled');
  const blocked = queued && (item.parents.some(name=>!data.items.some(i=>i.name === name)) ||
    !!notice && !/^(Waiting for |future$|queue paused$|daily limit|eligible$)/i.test(notice));
  if (blocked || phase === 'Needs review' || phase === 'Check note' || item.issue) {
    views.push('Needs You','Failed or blocked');
  } else if (phase === 'Queued' && !scheduled && !waiting && !data.stats.paused && !data.unavailable &&
      !notice && available(data) >= 1 + item.reviewers.length) {
    views.push('Ready');
  }
  return views;
}

export function queueHealth(data: QueueData) {
  const {stats} = data;
  if (data.unavailable) return 'Runner status unavailable · ' + data.unavailable;
  if (!stats.last || stats.stale) return stats.last ? 'Runner overdue' : 'Runner status unknown';
  if (stats.workers?.length) return 'Processing · ' + stats.workers.map(agentLabel).join(', ');
  if (stats.paused) return 'Pickup paused';
  if (available(data) === 0) return 'Daily capacity exhausted';
  if (data.items.some(i=>i.phase === 'In progress')) return 'In progress · Active agent unconfirmed';
  if (data.items.some(i=>/unavailable|not installed|not found|CLI failed/i.test(i.issue || i.notice || ''))) return 'Check agent availability · See Needs You';
  if (data.items.some(i=>i.phase === 'Needs review')) return 'Last check received · Review held work';
  if (data.items.some(i=>i.phase === 'Queued' && /^Waiting for /.test(i.notice || ''))) return 'Waiting for dependencies';
  if (data.items.some(i=>i.phase === 'Queued')) return 'Last check received · Awaiting pickup';
  return 'Idle · Waiting for approved work';
}

export interface QueueViewState { filter?: string; query?: string; sort?: string }

function renderBoard(host: HTMLElement, app: App, filter: string, open?: (filter:string)=>void, state: QueueViewState = {}) {
  const root = host.createDiv({cls:'bob-wq'});
  let query = state.query || '', sort = state.sort || 'activity';
  let generation = 0;
  async function refresh() {
    const id = ++generation;
    try {
      const data = await list(app);
      if (id !== generation) return;
      paint(data);
    } catch (error) {
      if (id !== generation) return;
      root.empty();
      note(root,'Queue unavailable. '+String(error));
      action(root,'Try again',refresh);
    }
  }
  function paint(data: QueueData) {
      root.empty();
      const {items,stats} = data;
      const rows = items.map(item=>({item,views:queueViews(item,data)}));
      const count = (view:string) => rows.filter(r=>r.views.includes(view)).length;
      const header = root.createDiv({cls:'bob-wq-row'});
      header.createEl('h2',{text:'Work Queue'});
      if (open) action(header,'Open Work Queue',()=>open('All'));
      if (!data.unavailable && data.settings) action(header,'New assignment',()=>newAssignment(app,undefined,refresh),true);
      action(header,'Refresh',refresh);
      const metrics = root.createDiv({cls:'bob-wq-metrics'});
      const metric = (name:string, value:number|string, target:string) => {
        const button = action(metrics,name,()=>open ? open(target) : selectFilter(target));
        button.createEl('strong',{text:String(value)});
      };
      metric('Ready / queued',count('Ready')+' / '+count('Queued'),'Queued');
      metric('In progress',count('Running'),'Running');
      metric('Awaiting approval',count('Awaiting approval'),'Awaiting approval');
      metric('Needs You',count('Needs You'),'Needs You');
      metric('Completed today',items.filter(i=>i.phase === 'Completed' && i.completed.startsWith(stats.today)).length,'Completed');
      metric('Calls left',available(data) == null ? '—' : available(data)+' / '+stats.limit,'All');
      note(root,queueHealth(data) + (stats.last ? ' · Last check ' + stats.last : ''));
      if (stats.paused) note(root,'New pickups are paused.');
      for (const warning of data.warnings) note(root,'Could not read ' + warning);
      if (open) {
        for (const label of ['Running','Needs You','Completed']) {
          const recent = rows.filter(r=>r.views.includes(label)).sort((a,b)=>b.item.completed.localeCompare(a.item.completed));
          if (recent.length) note(root,label+' · '+recent.slice(0,2).map(r=>r.item.title).join(', '));
        }
        return;
      }
      const controls = root.createDiv({cls:'bob-wq-row'});
      const filters = ['All','Drafts','Awaiting approval','Ready','Queued','Scheduled','Running',
        'Waiting for dependencies','Needs You','Paused','Completed','Failed or blocked'];
      const view = choice(controls,'View',Object.fromEntries(filters.map(s=>[s,s])),filter);
      const search = controls.createEl('label',{text:'Search'}).createEl('input',{type:'search'});
      search.value = query;
      const order = choice(controls,'Sort by',{activity:'Last activity',title:'Title',priority:'Priority',scheduled:'Earliest date'},sort);
      const result = root.createDiv();
      function selectFilter(name:string) {
        state.filter = filter = name;
        view.value = name;
        draw();
      }
      function draw() {
        result.empty();
        const priority = ['high','normal','low'];
        const found = rows.filter(({item:i,views})=>views.includes(filter) &&
          [i.title,i.project,i.priority,i.phase,i.agent,...i.reviewers,i.issue,i.notice].join(' ').toLowerCase().includes(query.trim().toLowerCase()));
        found.sort(({item:a},{item:b})=>sort === 'activity' ? (b.modified || 0)-(a.modified || 0) || b.completed.localeCompare(a.completed) :
          sort === 'priority' ? priority.indexOf(a.priority)-priority.indexOf(b.priority) :
          sort === 'title' ? a.title.localeCompare(b.title) : a.scheduled.localeCompare(b.scheduled));
        if (!found.length) note(result,'No assignments in this view.');
        for (const {item,views} of found) {
          const card = result.createEl('article');
          card.createEl('strong',{text:item.title});
          note(card,[item.project,item.priority,item.phase,...views.filter(v=>['Ready','Waiting for dependencies','Scheduled','Needs You'].includes(v)),
            item.completed || item.scheduled,item.modified && 'Updated '+new Date(item.modified).toLocaleString()].filter(Boolean).join(' · '));
          note(card,agentLabel(item.agent)+(item.reviewers.length ? ' → '+item.reviewers.map(agentLabel).join(' + ') : '')+
            ' · '+(1+item.reviewers.length)+' estimated call(s)');
          if (item.parents.length) note(card,'Depends on '+item.parents.map(p=>describe(data,p)).join(', '));
          note(card,item.issue || item.notice);
          action(card,item.phase === 'Completed' ? 'Inspect result' : item.editable ? 'Review assignment' : 'View assignment',()=>{
            const modal = new AssignmentModal(app,data,refresh);
            modal.open();
            modal.review(item);
          });
        }
      }
      search.oninput = () => { state.query = query = search.value; draw(); };
      view.onchange = () => selectFilter(view.value);
      order.onchange = () => { state.sort = sort = order.value; draw(); };
      draw();
  }
  root.addEventListener?.('bob-queue-refresh', () => {
    if (!root.contains(root.ownerDocument.activeElement)) void refresh();
  });
  paint(queuePreview(app));
  return refresh();
}

export function renderQueue(host: HTMLElement, app: App, filter = 'All', state: QueueViewState = {}) {
  return renderBoard(host,app,filter,undefined,state);
}

export function renderQueueSummary(host: HTMLElement, app: App, open: (filter:string)=>void) {
  return renderBoard(host,app,'All',open);
}

export async function renderQueueSettings(host: HTMLElement, app: App) {
  const root = host.createDiv({cls:'bob-wq'});
  root.createEl('h3',{text:'Agent coordination'});
  note(root,restrictions);
  note(root,'The scheduler checks every 15 minutes. Only explicitly approved work may run. Defaults apply to new assignments.');
  try {
    const data = await list(app);
    note(root,queueHealth(data));
    if (data.unavailable) return;
    note(root,'Local helper connected. Client availability is confirmed only during execution.');
    const diagnostics = panel(root,'Runner diagnostics');
    note(diagnostics,'Last check · '+(data.stats.last || 'Unknown'));
    note(diagnostics,'Calls reserved · '+(data.stats.stale ? 'Unknown' : data.stats.used ?? 'Unknown'));
    for (const item of data.items) if (item.notice || item.issue) note(diagnostics,item.title+' · '+(item.issue || item.notice));
    const prefs = await request<Preferences>(app,{action:'preferences'});
    const read = team(root,prefs.fields,()=>{});
    const limit = root.createEl('label',{text:'Daily call limit'}).createEl('input',{type:'number'});
    limit.min = '1';
    limit.max = String(Math.min(prefs.ceiling,10));
    limit.value = String(prefs.fields.limit);
    const paused = check(root,'Pause new pickups',prefs.fields.paused);
    action(root,'Save preferences',async ()=>{
      if (!limit.value || !limit.reportValidity()) throw Error('Choose a daily limit from 1 to '+limit.max+'.');
      await request(app,{action:'settings',version:prefs.version,fields:{...read(),limit:limit.valueAsNumber,paused:paused.checked}});
      new Notice('Queue preferences saved.');
      root.remove();
      await renderQueueSettings(host,app);
    },true);
  } catch (error) { note(root,'Preferences unavailable. '+String(error)); }
}
