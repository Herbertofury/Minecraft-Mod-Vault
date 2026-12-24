'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { test } = require('node:test');

const source = fs.readFileSync(path.join(__dirname, '..', 'web', 'testgrid.js'), 'utf8');
function deferred() {
  let resolve, reject;
  const promise = new Promise((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function control(dataset = {}) {
  const classes = new Set(), handlers = {};
  return {
    dataset, value: '', textContent: '', onclick: null, onchange: null,
    classList: { toggle(name, force) { if (force) classes.add(name); else classes.delete(name); },
      contains(name) { return classes.has(name); } },
    addEventListener(name, fn) { handlers[name] = fn; },
    click() { return handlers.click?.() ?? this.onclick?.(); },
  };
}
function panel() {
  let markup = '', buttons = [], open, cancel;
  return {
    get innerHTML() { return markup; },
    set innerHTML(value) {
      markup = value;
      buttons = [...value.matchAll(/<button class="testgrid-run[^"]*" data-testgrid-run="([^"]+)"/g)]
        .map(match => control({ testgridRun: match[1] }));
      open = value.includes('data-testgrid-open') ? control() : null;
      cancel = value.includes('data-testgrid-cancel=') ? control() : null;
    },
    querySelectorAll(selector) { return selector === '[data-testgrid-run]' ? buttons : []; },
    querySelector(selector) {
      return selector === '[data-testgrid-open]' ? open : selector === '[data-testgrid-cancel]' ? cancel : null;
    },
  };
}
function run(id, status = 'running') {
  return { id, name: 'Run ' + id, edition: 'java', status, gameVersion: '1.20.1',
    runDirectory: '/fixture/' + id, steps: [], artifacts: [] };
}
async function setup() {
  const elements = Object.fromEntries(['testgridManifest','testgridEditorStatus','testgridCapabilities',
    'testgridHost','testgridRunCount','testgridPreset','testgridValidate','testgridRun','testgridRefresh']
    .map(id => [id, control()]));
  elements.testgridRunList = panel();
  elements.testgridReport = panel();
  let listDeferred = false, listCalls = 0, poll;
  const details = [], lists = [], cancellations = [], opened = [];
  async function api(url, options) {
    if (url === '/api/testgrid/capabilities') return { host: { os: 'fixture', arch: 'x64' }, schemaVersion: 1, runtimes: [] };
    if (url === '/api/testgrid/runs') {
      listCalls++;
      if (!listDeferred) return { runs: [run('A'), run('B')] };
      const wait = deferred(); lists.push(wait); return wait.promise;
    }
    if (url.startsWith('/api/testgrid/runs?id=')) {
      const wait = deferred(); details.push({ id: decodeURIComponent(url.split('=')[1]), ...wait }); return wait.promise;
    }
    if (url === '/api/testgrid/cancel') {
      cancellations.push(JSON.parse(options.body).id); return { ok: true };
    }
    if (url === '/api/testgrid/run') return run('B');
    throw Error('Unexpected API request: ' + url);
  }
  const document = { getElementById: id => elements[id],
    querySelector: () => ({ classList: { contains: () => true } }) };
  const window = { setTimeout() {}, setInterval(fn) { poll = fn; return 1; } };
  const context = vm.createContext({ document, window, api, URLSearchParams, TOKEN: 'fixture',
    esc: value => String(value), icon: () => '', fmtBytes: value => String(value),
    showToast() {}, openExternal: value => opened.push(value) });
  vm.runInContext(source, context);
  await window.TestGridStudio.activate();
  return { elements, details, lists, cancellations, opened,
    click(id) {
      const button = elements.testgridRunList.querySelectorAll('[data-testgrid-run]').find(b => b.dataset.testgridRun === id);
      assert.ok(button, id); return button.onclick();
    },
    report: () => elements.testgridReport.innerHTML,
    control: name => elements.testgridReport.querySelector('[data-testgrid-' + name + ']'),
    deferLists() { listDeferred = true; },
    listCalls: () => listCalls,
    poll: () => poll(),
  };
}
async function turn() { await new Promise(resolve => setImmediate(resolve)); }

test('late older success cannot replace the currently selected evidence or controls', async () => {
  const ui = await setup();
  const a = ui.click('A'), b = ui.click('B');
  ui.details[1].resolve(run('B')); await b;
  assert.match(ui.report(), /<h3>Run B<\/h3>/);
  ui.details[0].resolve(run('A')); await a;
  assert.match(ui.report(), /<h3>Run B<\/h3>/);
  assert.doesNotMatch(ui.report(), /data-testgrid-cancel="A"/);
});
test('late failure cannot hide the current report; a mismatched response is refused', async () => {
  const ui = await setup();
  const a = ui.click('A'), b = ui.click('B');
  ui.details[1].resolve(run('B')); await b;
  ui.details[0].reject(Error('old failed')); await a;
  assert.match(ui.report(), /<h3>Run B<\/h3>/);
  const mismatch = ui.click('B');
  ui.details[2].resolve(run('A')); await mismatch;
  assert.match(ui.report(), /does not match the selected run/);
  assert.equal(ui.control('cancel'), null);
});
test('switching runs clears old report actions, and only current visible controls operate', async () => {
  const ui = await setup();
  const a = ui.click('A'); ui.details[0].resolve(run('A')); await a;
  const oldCancel = ui.control('cancel'), oldOpen = ui.control('open');
  const b = ui.click('B');
  await oldCancel.click(); await oldOpen.click();
  assert.deepEqual(ui.cancellations, []);
  assert.deepEqual(ui.opened, []);
  assert.match(ui.report(), /Loading selected run/);
  assert.equal(ui.control('cancel'), null);
  ui.details[1].resolve(run('B')); await b;
  await ui.control('cancel').click(); await ui.control('open').click();
  assert.deepEqual(ui.cancellations, ['B']);
  assert.deepEqual(ui.opened, ['/fixture/B']);
});
test('late run history response cannot overwrite newer history', async () => {
  const ui = await setup(); ui.deferLists();
  const first = ui.elements.testgridRefresh.onclick(), next = ui.elements.testgridRefresh.onclick();
  ui.lists[1].resolve({ runs: [run('B')] }); await next;
  ui.lists[0].resolve({ runs: [run('A')] }); await first;
  assert.match(ui.elements.testgridRunList.innerHTML, /data-testgrid-run="B"/);
  assert.doesNotMatch(ui.elements.testgridRunList.innerHTML, /data-testgrid-run="A"/);
});
test('polling is single-flight and retains visible same-run actions until new evidence arrives', async () => {
  const ui = await setup();
  const selected = ui.click('A'); ui.details[0].resolve(run('A')); await selected;
  const before = ui.listCalls();
  ui.deferLists();
  const tick = ui.poll(), overlapping = ui.poll();
  assert.equal(ui.listCalls(), before + 1);
  await overlapping;
  ui.lists[0].resolve({ runs: [run('A'), run('B')] });
  await turn();
  assert.equal(ui.details.length, 2);
  await ui.control('cancel').click();
  assert.deepEqual(ui.cancellations, ['A']);
  ui.details[1].resolve(run('A','passed')); await tick;
  assert.equal(ui.listCalls(), before + 1, 'the poll must not refetch run history after detail');
  assert.equal(ui.control('cancel'), null);
  assert.match(ui.report(), /id=A&kind=report/);
});
test('starting a run retains ordinary selection and one history refresh', async () => {
  const ui = await setup();
  const before = ui.listCalls();
  const started = ui.elements.testgridRun.onclick();
  await turn();
  assert.equal(ui.details.length, 1);
  assert.equal(ui.details[0].id, 'B');
  ui.details[0].resolve(run('B')); await started;
  assert.match(ui.report(), /<h3>Run B<\/h3>/);
  assert.equal(ui.listCalls(), before + 1);
});
