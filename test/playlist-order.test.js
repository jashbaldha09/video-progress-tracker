const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const handler = require('../api/youtube/playlist');

test('YouTube positions determine order across pages and shuffled video details', async t => {
  const key = process.env.YOUTUBE_API_KEY;
  process.env.YOUTUBE_API_KEY = 'test';
  t.after(() => {
    if (key === undefined) delete process.env.YOUTUBE_API_KEY;
    else process.env.YOUTUBE_API_KEY = key;
  });
  const item = position => ({ snippet: { position }, contentDetails: { videoId: String(position) } });
  const replies = [
    { items: [{ snippet: { title: 'Course' } }] },
    { items: [item(16), item(17)], nextPageToken: 'page2' },
    { items: [item(0), item(1)] },
    { items: ['17', '1', '0', '16'].map(id => ({ id, contentDetails: { duration: 'PT1M' } })) }
  ];
  t.mock.method(global, 'fetch', async () => Response.json(replies.shift()));
  let result;
  await handler({ method: 'GET', query: { list: 'course' } }, {
    setHeader() {}, end(body) { result = JSON.parse(body); }
  });
  assert.deepEqual(result.videos.map(video => video.id), ['0', '1', '16', '17']);
});

const source = fs.readFileSync(require.resolve('../public/js/api.js'), 'utf8');
function browser(storage, fetch) {
  const window = { AppUtils: {} };
  vm.runInNewContext(source, { window, fetch, localStorage: {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value)
  } });
  return window.AppApi;
}

test('repair saved tasks, preserve progress and manual slots, refresh on reimport', async () => {
  const storage = new Map();
  const rows = ['17', '18', null, '1', '2'].map(id => ({
    id: id || 'manual', video_id: id, playlist_id: id && 'course', done: id === '1'
  }));
  const query = { select() { return this; }, eq() { return this; }, order: () => ({ data: rows }) };
  const client = { auth: { getUser: () => ({ data: { user: {} } }) }, from: () => query };
  let ids = ['1', '2', '17', '18'];
  const api = browser(storage, async () => Response.json({ videos: ids.map(id => ({ id })) }));
  api.setClient(client);
  const tasks = await api.loadTasks('project');
  assert.deepEqual(tasks.map(t => t.id), ['1', '2', 'manual', '17', '18']);
  assert.equal(tasks[0].done, true);
  ids = ['2', '1', '17', '18'];
  await api.fetchPlaylist('course');
  assert.equal((await api.orderTasks(tasks))[0].id, '2');
  const reload = browser(storage);
  reload.setClient(client);
  assert.deepEqual((await reload.loadTasks('project')).map(t => t.id), ['2', '1', 'manual', '17', '18']);
});
