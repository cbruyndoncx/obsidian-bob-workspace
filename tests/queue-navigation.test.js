const assert = require('node:assert/strict');
const { loadMainFunctions } = require('./load-main-functions');
const { includeWorkQueue } = loadMainFunctions(['includeWorkQueue']);
const queue = 'planner.work-queue';
const ids = groups => groups.flatMap(group => (group.items || []).map(item => item.id));
const legacy = [{id:'divider'}, {id:'planner', items:['tasknotes','worklists','projects'].map(name=>({id:'planner.'+name}))}];
includeWorkQueue(legacy);
includeWorkQueue(legacy);
assert.deepEqual(ids(legacy), ['planner.tasknotes','planner.worklists',queue,'planner.projects']);
legacy.unshift({id:'custom',items:legacy[1].items.splice(2,1)});
includeWorkQueue(legacy);
assert.equal(ids(legacy)[0],queue);
assert.equal(ids(legacy).length,4);
for (const name of ['bob','cadence','crm','emai','minimal']) {
  const groups = JSON.parse(JSON.stringify(require('../templates/workspace-'+name+'.json').navigation.groups));
  const before = ids(groups);
  includeWorkQueue(groups);
  assert.deepEqual(ids(groups),before);
  assert.equal(before.filter(id=>id===queue).length, Number(before.includes('planner.tasknotes')));
}
console.log('queue-navigation.test.js: ok');
