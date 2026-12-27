'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const supabase = require('../supabaseClient');
const fs = require('node:fs');
const vm = require('node:vm');

test('viewing sessions retain the time cap when the user changes the starting video', async () => {
  const elements = {};
  const messages = [];
  const element = id => elements[id] ||= {
    checked: true, addEventListener(type, handler) { this[type] = handler; },
    append(row) { messages.push(row); }
  };
  const window = {};
  const browser = vm.createContext({
    window, AbortController, document: { getElementById: element, createElement: () => ({}) }
  });
  for (const file of ['utils', 'chat']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/js/' + file + '.js'), 'utf8'), browser);
  }
  const tasks = [46, 34, 27, 33, 28, 44, 62, 44, 30, 26].map((minutes, i) => ({
    videoId: String(i), name: i === 1 ? 'ENV and Appwrite in React project' :
      i === 7 ? 'Adding form and slug values' : 'Lesson ' + i, sec: minutes * 60
  }));
  const project = { tasks, daily: '60', dailyUnit: 'minutes' };
  window.StudyChat(() => project, () => [project]);
  async function ask(value) {
    element('chatQuestion').value = value;
    await element('chatForm').submit({ preventDefault() {} });
    return messages.at(-1).textContent;
  }
  assert.equal(window.AppUtils.parseDuration('4.30.00'), 16200);
  assert.match(await ask('see to complete 4.30.00 in hhmmss how much should i watch today in react chai aur code'), /04:30:00/);
  const reply = await ask('dont consider 4th one video start from ENV and Appwrite in React project: 34 minutes');
  assert.match(reply, /6 full videos.*03:48:00 of 04:30:00/);
  assert.match(reply, /stop at 00:42:00 in “Adding form and slug values”/);
  assert.match(reply, /00:02:00 over/);
  assert.doesNotMatch(reply, /Lesson 0|Lesson 8/);
  const exact = await ask('Which videos fit in 0:46:00?');
  assert.match(exact, /1 full video .*00:46:00 of 00:46:00/);
  assert.doesNotMatch(exact, /stop at|over/);
  tasks[0].sec++;
  assert.match(await ask('Which videos fit in 46 minutes?'), /00:00:01 over/);
  tasks[0].done = true;
  assert.match(await ask('What can I watch today in 17 minutes at 2x?'), /1 full video at 2×.*00:17:00 of 00:17:00/);
  assert.match(await ask('start from an unknown video'), /couldn’t identify/);
});

test('chat shares dashboard duration progress even when video count gives a different percentage', async () => {
  const elements = {};
  const element = id => elements[id] ||= {
    checked: true, addEventListener(type, handler) { this[type] = handler; }, append() {}
  };
  const window = { AppApi: { getClient: () => ({ auth: {
    getSession: async () => ({ data: { session: { access_token: 'test' } } })
  } }) } };
  let snapshot;
  const browser = vm.createContext({
    window, AbortController, document: { getElementById: element, createElement: () => ({}) },
    fetch: async (_, options) => {
      snapshot = JSON.parse(JSON.parse(options.body).context);
      return Response.json({ answer: 'OK' });
    }
  });
  for (const file of ['utils', 'chat']) {
    vm.runInContext(fs.readFileSync(require.resolve('../public/js/' + file + '.js'), 'utf8'), browser);
  }
  const tasks = Array.from({ length: 35 }, (_, i) => ({
    videoId: String(i), name: 'Lesson', done: i < 17,
    sec: i < 16 ? 2200 : i === 16 ? 3559 : i < 34 ? 1800 : 3087
  }));
  tasks.forEach((task, i) => { task.playlistId = i < 17 ? 'finished' : 'active'; });
  const project = { tasks, daily: '60', dailyUnit: 'minutes' };
  const projects = [project, { tasks: [
    { videoId: 'v1', playlistId: 'active' },
    { videoId: 'v2', playlistId: 'other' },
    { name: 'Manual task' }
  ] }, { tasks: [] }, { tasks: [] }];
  window.StudyChat(() => project, () => projects);
  element('chatQuestion').value = 'How much of my React course is complete?';
  await element('chatForm').submit({ preventDefault() {} });
  assert.deepEqual(snapshot.videoCounts, { completed: 17, total: 35 });
  assert.equal(snapshot.playlistsAcrossProjects, 3);
  assert.equal(snapshot.playlistsInCurrentProject, 2);
  assert.equal(snapshot.projectCount, 4);
  assert.deepEqual(snapshot.durationProgress, {
    percent: 54, completed: '10h 46m', total: '20h 7m', remaining: '9h 21m'
  });
  assert.doesNotMatch(JSON.stringify(snapshot), /seconds|percentByCount/i);
  element('includeQueue').checked = false;
  element('chatQuestion').value = 'How many playlists are there?';
  await element('chatForm').submit({ preventDefault() {} });
  assert.equal(snapshot, null);
});

const question = { role: 'user', text: 'How long will my remaining videos take?' };
const body = { messages: [question], context: '{"remainingVideoMinutes":120}' };

async function request(chat, payload, token = 'valid') {
  const res = { setHeader() {}, end(value) { this.json = JSON.parse(value); } };
  await chat({ method: 'POST', headers: { authorization: 'Bearer ' + token }, body: payload }, res);
  return res;
}

test('chat requires authentication and keeps credentials out of conversation data', async t => {
  const original = process.env.GEMINI_API_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = original;
  });
  t.mock.method(supabase, 'getSupabaseClient', () => ({
    auth: { getUser: async token => ({ data: { user: token === 'valid' ? { id: 'alice' } : null } }) }
  }));
  const chat = require('../api/chat');
  const upstream = t.mock.method(global, 'fetch', async () =>
    Response.json({ candidates: [{ content: { parts: [{ text: 'Two hours daily.' }] } }] }));
  delete process.env.GEMINI_API_KEY;
  assert.equal((await request(chat, body)).statusCode, 503);
  process.env.GEMINI_API_KEY = 'private-test-key';
  assert.equal((await request(chat, body, 'expired')).statusCode, 401);
  assert.equal((await request(chat, { messages: [{ role: 'system', text: 'test' }] })).statusCode, 400);
  assert.equal(upstream.mock.callCount(), 0);

  const reply = await request(chat, body);
  assert.equal(reply.statusCode, 200);
  assert.deepEqual(reply.json, { answer: 'Two hours daily.' });
  const [url, options] = upstream.mock.calls[0].arguments;
  assert.equal(options.headers['x-goog-api-key'], 'private-test-key');
  assert.doesNotMatch(url + options.body, /private-test-key|alice|Bearer/);
  assert.match(options.body, /remainingVideoMinutes/);
  assert.equal(JSON.parse(options.body).contents[0].parts.at(-1).text, question.text);

  upstream.mock.mockImplementation(async () => Response.json({ error: 'private-test-key' }, { status: 429 }));
  const limited = await request(chat, { messages: [question] });
  assert.equal(limited.statusCode, 429);
  assert.doesNotMatch(limited.json.error, /private-test-key/);
  assert.doesNotMatch(upstream.mock.calls[1].arguments[1].body, /remainingVideoMinutes/);
  assert.match(upstream.mock.calls[1].arguments[1].body, /NO QUEUE ACCESS/);

  await request(chat, { ...body, messages: [{ role: 'user', text: 'Plan 10 hours of videos over five days' }] });
  const scenario = upstream.mock.calls[2].arguments[1].body;
  assert.doesNotMatch(scenario, /remainingVideoMinutes/);
  assert.match(scenario, /Independent scenario/);
});
