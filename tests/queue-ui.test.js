const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { transformSync } = require('esbuild');

// Headless interaction tests. No Obsidian instance, process invocation or real vault.
class Element {
  constructor(tag, options = {}) {
    this.tag = tag;
    this.children = [];
    Object.assign(this, options);
  }
  createEl(tag, options) {
    const child = new Element(tag, options);
    this.children.push(child);
    return child;
  }
  createDiv(opts) { return this.createEl('div', opts); }
  createSpan(opts) { return this.createEl('span', opts); }
  empty() { this.children = []; }
  addClass() {}
  focus() {}
  setText(text) { this.text = text; }
  all() { return [this, ...this.children.flatMap(child=>child.all())]; }
  find(text) {
    const el = this.all().find(child => child.text === text);
    assert(el, 'Expected '+text);
    return el;
  }
}

let modal;
class Modal {
  constructor(app) {
    this.app = app;
    this.titleEl = new Element('h1');
    this.contentEl = new Element('div');
  }
  open() { modal = this.contentEl; }
  close() { modal = null; }
}

const data = {
  items: [], warnings: [], settings: { limit: 10, paused: false, agent: 'codex', reviewers: ['claude'] },
  stats: { today: '2026-01-03', last: '2026-01-03 15:00', limit: 10, used: 8, stale: false }
};
const writes = [];
async function request(app, req) {
  if (req.action === 'list') return data;
  writes.push(req);
  if (req.action === 'create') {
    const draft = { ...req.fields, phase: 'Draft', name: 'item', version: 'v1', completed: '', editable: true };
    data.items.push(draft);
    return draft;
  }
}
const ui = {};
const source = fs.readFileSync(path.join(__dirname,'../src/work-queue-ui.ts'), 'utf8');
vm.runInNewContext(transformSync(source,{loader:'ts',format:'cjs'}).code,{
  module: ui,
  require: name=>name === 'obsidian' ? { Modal, Notice: class {} } : { request, queuePreview:()=>({...data,settings:null,unavailable:"Checking"}) }
});
const { renderQueue, renderQueueSummary, newAssignment, queueViews, queueHealth } = ui.exports;

(async()=>{
  const home = new Element('div');
  let chosen;
  const pending = renderQueueSummary(home,{},view=>chosen=view);
  assert(home.find('Work Queue'));
  assert(!home.all().some(e=>e.text === 'New assignment'));
  await pending;
  await home.find('Needs You').onclick();
  assert.equal(chosen,'Needs You');
  await newAssignment({},'Source task');
  assert.equal(modal.find('Assignment title').children[0].value,'');
  modal.find('Assignment title').children[0].value = 'Test';
  modal.find('What should BOB deliver?').children[0].value = 'Draft';
  const lead = modal.find('Lead agent').children[0];
  lead.value = 'claude';
  lead.onchange();
  assert(modal.all().some(e=>e.type === 'checkbox' && e.disabled && !e.checked));
  await modal.find('Save draft').onclick();
  assert.equal(writes.length,1);
  assert.equal(writes[0].fields.linkedTask,'Source task');
  assert.equal(writes[0].fields.reviewers.length,0);
  assert.equal(writes[0].fields.agent,'claude');
  const consent = modal.all().find(el=>el.type==='checkbox');
  const approve = modal.find('Approve and queue');
  assert(approve.disabled);
  await approve.onclick();
  assert.equal(writes.length,1);
  consent.checked = true;
  consent.onchange();
  await approve.onclick();
  assert.equal(writes[1].action,'approve');
  assert.equal(writes[1].version,'v1');
  assert.strictEqual(writes[1].confirmed,true);

  const item = data.items[0];
  Object.assign(item,{phase:'Queued', editable:false});
  assert(queueViews(item,data).includes('Ready'));
  assert(queueViews({...item,parents:['missing']},data).includes('Needs You'));
  assert(queueViews({...item,notice:'No verified result for parent'},data).includes('Failed or blocked'));
  assert(queueViews({...item,scheduled:'2026-01-04'},data).includes('Scheduled'));
  assert(!queueViews({...item,reviewers:['codex','gemini']},data).includes('Ready'));
  data.stats.stale = true;
  assert.match(queueHealth(data),/overdue/);
  assert(!queueViews(item,data).includes('Ready'));
  const root = new Element('div');
  Object.assign(item,{phase:'Needs review',evidence:'Saved review conclusion'});
  await renderQueue(root,{});
  await root.find('View assignment').onclick();
  modal.find('Saved review conclusion');
  await modal.find('Prepare corrected retry').onclick();
  await modal.find('Save draft').onclick();
  assert.equal(writes[2].action,'retry');
  assert.equal(writes[2].version,'v1');
  assert(!writes[2].confirmed);
  assert.equal(item.evidence,'Saved review conclusion');
  data.unavailable = 'Mobile';
  const mobile = new Element('div');
  await renderQueue(mobile,{});
  assert(!mobile.all().some(e=>e.text==='New assignment'));
  await mobile.find('View assignment').onclick();
  assert(!modal.all().some(e=>e.text==='Prepare corrected retry'));
  console.log('queue-ui.test.js: ok');
})().catch(error=>{ console.error(error); process.exitCode = 1; });

// Exercise the original personal form with the optional delegation choice.
{
  const bundle = {};
  const code = fs.readFileSync(path.join(__dirname,'../src/modals/entity-create.ts'),'utf8');
  class FormNode extends Element {
    constructor(tag,opts) {
      super(tag,opts);
      this.dataset = {};
      this.value = '';
      this.classList = { toggle() {} };
    }
    createEl(tag,opts) { const el = new FormNode(tag,opts); this.children.push(el); return el; }
    addEventListener(name,fn) { this[name] = fn; }
    toggleClass() {}
  }
  class FormModal {
    constructor() { this.contentEl = new FormNode('div'); }
    close() {}
  }
  vm.runInNewContext(transformSync(code,{loader:'ts',format:'cjs'}).code,{
    module:bundle,setTimeout,
    require:()=>({Modal:FormModal,ENTITIES:{task:{label:'Task',fields:[{key:'title',label:'Title'}]}},
      primaryFieldKey:()=> 'title', isReadOnlyField:()=>false, resolveEntityFieldDefault:()=>undefined,
      scalarFieldValue:(_,v)=>v})
  });
  let result, delegated = 0;
  const form = new bundle.exports.BobEntityCreateModal({},'task',{
    delegate:()=>delegated++,delegationAvailable:new Promise(()=>{}),onSubmit:r=>result=r
  });
  form.onOpen();
  const field = form.contentEl.all().find(n=>n.tag==='input');
  field.value = 'Private task';
  field.input();
  const owner = form.contentEl.all().find(n=>n.tag==='select');
  assert(form.contentEl.find('AI agent').disabled);
  owner.selectedIndex = 1;
  owner.onchange();
  assert.equal(delegated,1);
  assert.equal(result,undefined);
  assert.equal(owner.selectedIndex,0);
  form.contentEl.find('Create Task').click();
  assert.equal(result.name,'Private task');
}
