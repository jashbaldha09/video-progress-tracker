const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const tick = () => new Promise(resolve => setImmediate(resolve));

// Run the browser entry point against a delayed database, sharing only tab storage.
async function boot(storage, userId) {
  const elements = new Map();
  function element(id) {
    if (!elements.has(id)) elements.set(id, {
      hidden: true, style: {}, dataset: {}, value: '',
      classList: { toggle() {}, add() {}, remove() {} },
      addEventListener(event, handler) { this[event] = handler; }, setAttribute() {}, querySelector: element
    });
    return elements.get(id);
  }
  const db = Promise.withResolvers();
  const session = { user: { id: userId } };
  const auth = {
    onAuthStateChange(callback) { this.notify = callback; },
    getSession: async () => ({ data: { session } })
  };
  const window = {
    addEventListener(event, listener) { this[event] = listener; },
    supabase: { createClient: () => ({ auth }) },
    AppIcons: { svg: () => '' },
    AppCharts: { renderCompletionDonut() {}, renderProjectProgressBars() {} },
    AppApi: {
      setClient() {}, loadProjects: () => db.promise,
      loadTasks: async () => [{ id: 'lesson', name: 'Lesson one', sec: 90, done: true }]
    }
  };
  const context = vm.createContext({
    window, console, fetch: async () => Response.json({}),
    document: {
      documentElement: element('html'), getElementById: element,
      querySelectorAll: () => [], addEventListener() {}
    },
    localStorage: { getItem: () => null, setItem() {} },
    sessionStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key)
    }
  });
  for (const file of ['utils', 'app']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/js/' + file + '.js'), 'utf8'), context);
    window.AppUtils.showToast = () => {};
  }
  await tick();
  return { element, auth, window, async finish(name) {
    db.resolve([{ id: 'course', name, daily: '60' }]);
    await tick();
  } };
}

test('theme switches leave the queue and player untouched', async () => {
  const { element, finish } = await boot(new Map(), 'alice');
  await finish('React');
  for (const id of ['taskList', 'playerFrame', 'playerDetails', 'projectList']) {
    Object.defineProperty(element(id), 'innerHTML', {
      set() { assert.fail('Theme toggle rebuilt ' + id); }
    });
  }
  for (const theme of ['dark', 'light']) {
    element('themeToggleBtn').click();
    assert.equal(element('html').dataset.theme, theme);
  }
});

test('cold load hides the empty dashboard, refresh restores progress before database replies', async () => {
  const storage = new Map();
  const first = await boot(storage, 'alice');
  assert.equal(first.element('app').hidden, true);
  assert.equal(first.element('authLoading').hidden, false);
  await first.finish('React');
  assert.equal(first.element('app').hidden, false);
  first.window.pagehide();
  const refresh = await boot(storage, 'alice');
  assert.equal(refresh.element('app').hidden, false);
  assert.equal(refresh.element('topbarProjectTitle').textContent, 'React');
  assert.equal(refresh.element('heroProgressCompleted').textContent, '1 of 1 completed');
  await refresh.finish('Renamed course');
  assert.equal(refresh.element('topbarProjectTitle').textContent, 'Renamed course');
});

test('another account cannot restore the snapshot and logout invalidates pending reads', async () => {
  const storage = new Map();
  const first = await boot(storage, 'alice');
  await first.finish('Private course');
  assert.ok(storage.size);
  const second = await boot(storage, 'bob');
  assert.equal(second.element('app').hidden, true);
  assert.doesNotMatch(second.element('projectList').innerHTML, /Private course/);
  second.auth.notify('SIGNED_OUT', null);
  await second.finish('Late response');
  assert.equal(second.element('app').hidden, true);
  assert.equal(storage.size, 0);
});
