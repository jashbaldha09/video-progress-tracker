'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const supabase = require('../supabaseClient');

const question = { role: 'user', text: 'How can I finish 10 hours in five days?' };
const body = { messages: [question], context: '{"remainingVideoSeconds":36000}' };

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
  assert.match(options.body, /36000/);
  assert.equal(JSON.parse(options.body).contents[0].parts.at(-1).text, question.text);

  upstream.mock.mockImplementation(async () => Response.json({ error: 'private-test-key' }, { status: 429 }));
  const limited = await request(chat, { messages: [question] });
  assert.equal(limited.statusCode, 429);
  assert.doesNotMatch(limited.json.error, /private-test-key/);
  assert.doesNotMatch(upstream.mock.calls[1].arguments[1].body, /36000/);
});
