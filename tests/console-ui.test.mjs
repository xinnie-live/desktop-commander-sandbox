import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';
import { translateText } from '../web/i18n.mjs';

// Execute the actual browser status/render functions with a minimal DOM and
// synthetic API. No Docker, browser session, or user data is involved.
const app = await readFile(new URL('../web/app.js', import.meta.url), 'utf8');
const rendering = app.slice(app.indexOf("let currentProjectState = 'unknown';"), app.indexOf('function updateManagementControls()'));
const polling = app.slice(app.indexOf('async function refresh()'), app.indexOf('async function runAction('));
function fixture() {
  const nodes = new Map();
  const element = (selector) => {
    if (!nodes.has(selector)) nodes.set(selector, { textContent: '', hidden: false, dataset: {}, classList: { toggle() {} }, setAttribute() {} });
    return nodes.get(selector);
  };
  const state = { failStatus: false, failOutput: false, workspaceError: '', notices: [], reads: 0 };
  const context = vm.createContext({
    $: element, Date, translateText,
    languagePicker: { language: 'en' },
    connectionLocalStatus: element('connection'), networkDialog: { open: false },
    document: { hidden: false }, lock: { hidden: true },
    pollInProgress: false, token: 'synthetic', lastWorkspaceRevision: null,
    lastResourcePollAt: 0, currentImagesReady: false, currentWorkspace: '', currentWorkspaceReadOnly: true,
    renderWorkspaceSelector() {}, updateManagementControls() {}, renderJob() {}, renderNetworkSettings() {},
    refreshWorkspaces: async () => {}, refreshResourceMetrics() {}, renderResourceSnapshot() {},
    showNotice(message) { state.notices.push(message); },
    async api() {
      state.reads++;
      if (state.failStatus) throw new Error('Synthetic status unavailable');
      return { status: { state: 'running', imagesReady: true, workspace: 'trial', project: 'trial', workspaceReadOnly: true }, workspaceError: state.workspaceError };
    },
    async refreshOutput() { if (state.failOutput) throw new Error('Synthetic log unavailable'); },
  });
  vm.runInContext(`${rendering}\n${polling}`, context);
  return { context, state, element, refresh: () => vm.runInContext('refresh()', context) };
}

test('status failure invalidates running label and recovery restores fresh status', async () => {
  const f = fixture();
  await f.refresh();
  assert.equal(f.element('.overview').dataset.state, 'running');
  f.state.failStatus = true;
  await f.refresh();
  assert.equal(f.element('#project-state').textContent, 'Device status unconfirmed');
  assert.notEqual(f.element('.overview').dataset.state, 'running');
  assert.match(f.element('#status-freshness').textContent, /^Last confirmed:/);
  assert.equal(f.element('#status-freshness').hidden, false);
  assert.equal(vm.runInContext('currentProjectState', f.context), 'unknown');
  assert.match(f.element('#build-guide').textContent, /Start Docker Desktop or Linux Docker Engine/);
  for (const id of ['start', 'build', 'stop', 'image-options', 'source-build', 'download-image']) {
    assert.equal(f.element(`#${id}-button`).disabled, true);
    assert.match(f.element(`#${id}-button`).title, /remote-device:doctor/);
  }
  f.state.failStatus = false;
  await f.refresh();
  assert.equal(f.element('.overview').dataset.state, 'running');
  assert.equal(f.element('#status-freshness').hidden, true);
});

test('a log request failure does not invalidate a successfully read container state', async () => {
  const f = fixture();
  f.state.failOutput = true;
  await f.refresh();
  assert.equal(f.element('.overview').dataset.state, 'running');
  assert.equal(f.element('#status-freshness').hidden, true);
  assert.equal(f.state.notices.at(-1), 'Synthetic log unavailable');
});

test('a fixed project keeps its confirmed container state when its workspace cannot refresh', async () => {
  const f = fixture();
  f.state.workspaceError = 'Synthetic workspace deleted';
  f.state.failOutput = true;
  await f.refresh();
  assert.equal(f.element('.overview').dataset.state, 'running');
  assert.equal(f.element('#status-freshness').hidden, true);
  assert.equal(f.element('#build-guide').hidden, true);
  assert.equal(f.state.notices.at(-1), 'Synthetic workspace deleted');
});

test('first status failure and language changes never invent a last-confirmed time', async () => {
  const f = fixture();
  f.state.failStatus = true;
  await f.refresh();
  assert.equal(f.element('#status-freshness').textContent, 'No container status has been received yet.');
  vm.runInContext("languagePicker.language = 'zh'; renderStatusFreshness();", f.context);
  assert.equal(f.element('#project-state').textContent, '设备状态待确认');
  assert.equal(f.element('#status-freshness').textContent, '尚未成功读取容器状态。');
});

test('run history refreshes on job transitions even when the output cursor already knows the job', () => {
  let refreshes = 0;
  const labels = new Map();
  const node = () => ({ hidden: false, disabled: false, textContent: '', classList: { toggle() {} } });
  const context = vm.createContext({
    $: (selector) => { if (!labels.has(selector)) labels.set(selector, node()); return labels.get(selector); }, Date, languagePicker: { language: 'en' },
    currentProjectState: 'running', currentImagesReady: true, actionInProgress: false, statusUnavailable: false, workspaceStatusError: '',
    currentRunId: null, currentAuthorizationUrl: '', selectedRunId: null,
    logsDialog: { open: true }, outputState: node(),
    buildButton: node(), startButton: node(), stopButton: node(),
    updateManagementControls() {}, updateResourceControls() {}, updateAuthorizationEntry() {},
    renderCurrentLogPreview() {}, resetAuthorizationFeedback() {},
    loadRunHistory() { refreshes++; },
  });
  const source = app.slice(app.indexOf('let renderedJob = null;'), app.indexOf("let currentProjectState = 'unknown';"));
  vm.runInContext(source, context);
  const render = (id, phase) => {
    context.input = { id, phase, kind: 'start', workspace: 'Original trial', startedAt: '2026-11-13T01:00:00Z' };
    vm.runInContext('renderJob(input)', context);
  };
  render('trial-1', 'starting');
  render('trial-1', 'running');
  render('trial-1', 'running');
  assert.equal(refreshes, 2, 'unchanged polling must not reload history');
  labels.get('#current-run-label').textContent = '';
  render('trial-1', 'finished');
  assert.match(labels.get('#current-run-label').textContent, /^Original trial · /, 'run label retains the workspace captured at start');
  render('trial-2', 'starting');
  assert.equal(refreshes, 4, 'stop and restart must update saved/active history');
});

test('authorization dismissal survives refresh without claiming success; a new challenge prompts again', async () => {
  let dismissed = false;
  let notice = '';
  const requests = [];
  function fixture() {
    const handlers = new Map();
    const nodes = new Map();
    const node = (id) => {
      if (!nodes.has(id)) nodes.set(id, { hidden: true, textContent: '', addEventListener(event, callback) { handlers.set(`${id}:${event}`, callback); } });
      return nodes.get(id);
    };
    const dialog = { open: false, close() { this.open = false; }, addEventListener(event, callback) { handlers.set(`dialog:${event}`, callback); } };
    const context = vm.createContext({
      URL, currentRunId: 'synthetic-run', currentAuthorizationVersion: 1,
      currentAuthorizationUrl: 'https://mcp.desktopcommander.app/device/verify?user_code=TEST-CODE',
      currentAuthorizationDismissed: dismissed, authorizationPromptedRunId: null,
      authorizationPromptedVersion: 0, authorizationManuallyOpened: false,
      authorizationDialog: dialog, authorizationLink: Object.assign(node('link'), { removeAttribute() {} }),
      authorizationCode: node('code'), authorizationState: node('state'), authorizationFeedbackDetail: node('detail'),
      authorizationCheckButton: node('check'), $: node,
      isSupportedAuthorizationUrl: (url) => url.hostname === 'mcp.desktopcommander.app',
      resetAuthorizationFeedback() {}, openDialog(target) { target.open = true; },
      document: { querySelectorAll() { return [dialog]; } }, workspaceCreateDialog: {}, actionInProgress: false,
      showNotice(message) { notice = message; },
      async api(path, options) { requests.push({ path, body: options.body }); dismissed = true; },
    });
    const begin = app.indexOf('function updateAuthorizationEntry()');
    vm.runInContext(app.slice(begin, app.indexOf('function renderRunHistory()', begin)), context);
    return { context, dialog, handlers, node, update: () => vm.runInContext('updateAuthorizationEntry()', context) };
  }

  const first = fixture();
  first.update();
  assert.equal(first.dialog.open, true);
  first.handlers.get('check:click')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(first.dialog.open, false);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].path, '/api/authorization-dismiss');
  assert.equal(requests[0].body.runId, 'synthetic-run');
  assert.equal(requests[0].body.authorizationVersion, 1);
  assert.match(notice, /不会代为确认云端授权/);

  const refreshed = fixture();
  refreshed.update();
  assert.equal(refreshed.dialog.open, false, 'dismissal suppresses a repeated prompt after refresh');
  assert.equal(refreshed.node('#authorization-reopen').hidden, false, 'the pending challenge remains accessible');
  refreshed.handlers.get('#authorization-reopen:click')();
  assert.equal(refreshed.dialog.open, true);
  const requestsBeforeReopenClose = requests.length;
  refreshed.handlers.get('#authorization-close:click')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(refreshed.dialog.open, false);
  assert.equal(requests.length, requestsBeforeReopenClose, 'closing a reopened dismissed dialog does not re-post');
  refreshed.context.currentAuthorizationUrl = 'https://mcp.desktopcommander.app/device/verify?user_code=NEXT-CODE';
  refreshed.context.currentAuthorizationVersion = 2;
  refreshed.context.currentAuthorizationDismissed = false;
  refreshed.update();
  assert.equal(refreshed.dialog.open, true, 'a new challenge in the same run must prompt');
  refreshed.context.currentAuthorizationUrl = '';
  refreshed.update();
  assert.equal(refreshed.dialog.open, false);
  assert.equal(refreshed.node('#authorization-reopen').hidden, true);

  for (const mode of ['#authorization-close:click', 'dialog:cancel', 'dialog:click']) {
    dismissed = false;
    const instance = fixture();
    instance.update();
    let prevented = false;
    instance.handlers.get(mode)({ target: instance.dialog, preventDefault() { prevented = true; } });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(instance.dialog.open, false, `${mode} must close the dialog`);
    if (mode === 'dialog:cancel') assert.equal(prevented, true);
    const afterRefresh = fixture();
    afterRefresh.update();
    assert.equal(afterRefresh.dialog.open, false, `${mode} must persist only the dismissal`);
    assert.equal(afterRefresh.node('#authorization-reopen').hidden, false);
  }
});

test('closing a stale authorization prompt reconciles silently on 409 without error notice', async () => {
  const notices = [];
  let refreshedOutput = 0;
  const handlers = new Map();
  const nodes = new Map();
  const node = (id) => {
    if (!nodes.has(id)) nodes.set(id, { hidden: true, textContent: '', addEventListener(event, callback) { handlers.set(`${id}:${event}`, callback); } });
    return nodes.get(id);
  };
  const dialog = { open: false, close() { this.open = false; }, addEventListener(event, callback) { handlers.set(`dialog:${event}`, callback); } };
  const context = vm.createContext({
    URL, currentRunId: 'synthetic-run', currentAuthorizationVersion: 1,
    currentAuthorizationUrl: 'https://mcp.desktopcommander.app/device/verify?user_code=TEST-CODE',
    currentAuthorizationDismissed: false, authorizationPromptedRunId: null,
    authorizationPromptedVersion: 0, authorizationManuallyOpened: false,
    authorizationDialog: dialog, authorizationLink: Object.assign(node('link'), { removeAttribute() {} }),
    authorizationCode: node('code'), authorizationState: node('state'), authorizationFeedbackDetail: node('detail'),
    authorizationCheckButton: node('check'), $: node,
    isSupportedAuthorizationUrl: (url) => url.hostname === 'mcp.desktopcommander.app',
    resetAuthorizationFeedback() {}, openDialog(target) { target.open = true; },
    document: { querySelectorAll() { return [dialog]; } }, workspaceCreateDialog: {}, actionInProgress: false,
    showNotice(message) { notices.push(message); },
    refreshOutput() { refreshedOutput += 1; },
    async api() {
      const error = new Error('授权提示已变化，请刷新当前状态。');
      error.status = 409;
      throw error;
    },
  });
  const begin = app.indexOf('function updateAuthorizationEntry()');
  vm.runInContext(app.slice(begin, app.indexOf('function renderRunHistory()', begin)), context);
  vm.runInContext('updateAuthorizationEntry()', context);
  assert.equal(dialog.open, true);
  handlers.get('#authorization-close:click')();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(dialog.open, false);
  assert.deepEqual(notices, []);
  assert.equal(refreshedOutput, 1);
});

test('pending authorization entry is translated', () => {
  assert.equal(translateText('查看设备授权', 'en'), 'View device authorization');
});

test('job polling accepts a cleared authorization URL rather than retaining the previous one', () => {
  const nodes = new Map();
  const node = () => ({ hidden: false, disabled: false, textContent: '', classList: { toggle() {} } });
  const context = vm.createContext({
    $: (key) => { if (!nodes.has(key)) nodes.set(key, node()); return nodes.get(key); },
    Date, languagePicker: { language: 'en' }, currentProjectState: 'running',
    currentImagesReady: true, actionInProgress: false, statusUnavailable: false, workspaceStatusError: '',
    currentRunId: null, currentAuthorizationUrl: '', currentAuthorizationVersion: 0,
    currentAuthorizationDismissed: false, selectedRunId: null, logsDialog: { open: false },
    outputState: node(), buildButton: node(), startButton: node(), stopButton: node(),
    updateManagementControls() {}, updateResourceControls() {}, updateAuthorizationEntry() {},
    renderCurrentLogPreview() {}, resetAuthorizationFeedback() {}, loadRunHistory() {},
  });
  vm.runInContext(app.slice(app.indexOf('let renderedJob = null;'), app.indexOf("let currentProjectState = 'unknown';")), context);
  context.job = { id: 'run', kind: 'start', phase: 'running', startedAt: '2026-11-29T00:00:00Z',
    authorizationUrl: 'https://mcp.desktopcommander.app/device/verify?user_code=TEST-CODE', authorizationVersion: 1, authorizationDismissed: false };
  vm.runInContext('renderJob(job)', context);
  assert.match(context.currentAuthorizationUrl, /TEST-CODE/);
  context.job.authorizationUrl = null;
  vm.runInContext('renderJob(job)', context);
  assert.equal(context.currentAuthorizationUrl, '');
});

test('image preparation and device startup are sequential primary actions', () => {
  const nodes = new Map();
  const node = () => ({ hidden: false, disabled: false, textContent: '', classList: { toggle() {} } });
  const build = node(), start = node(), stop = node();
  const context = vm.createContext({
    $: key => { if (!nodes.has(key)) nodes.set(key, node()); return nodes.get(key); },
    currentProjectState: 'stopped', currentImagesReady: false, actionInProgress: false, statusUnavailable: false, workspaceStatusError: '',
    currentRunId: null, logsDialog: { open: false }, outputState: node(),
    buildButton: build, startButton: start, stopButton: stop,
    updateManagementControls() {}, updateResourceControls() {},
  });
  vm.runInContext(app.slice(app.indexOf('let renderedJob = null;'), app.indexOf("let currentProjectState = 'unknown';")), context);
  vm.runInContext('renderJob(null)', context);
  assert.equal(build.hidden, false);
  assert.equal(start.hidden, true);
  context.currentImagesReady = true;
  vm.runInContext('renderJob(null)', context);
  assert.equal(build.hidden, true);
  assert.equal(start.hidden, false);
  context.currentProjectState = 'running';
  vm.runInContext('renderJob(null)', context);
  assert.equal(start.hidden, true);
  assert.equal(stop.hidden, false);
  context.statusUnavailable = true;
  vm.runInContext('renderJob(null)', context);
  assert.equal(start.disabled, true);
  assert.equal(build.disabled, true);
  assert.equal(stop.disabled, true);
  context.statusUnavailable = false;
  vm.runInContext('renderJob(null)', context);
  assert.equal(stop.disabled, false);
  context.workspaceStatusError = 'Synthetic workspace deleted';
  vm.runInContext('renderJob(null)', context);
  assert.equal(stop.disabled, false);
  context.currentProjectState = 'stopped';
  vm.runInContext('renderJob(null)', context);
  assert.equal(start.disabled, true);
  assert.equal(build.disabled, true);
});
