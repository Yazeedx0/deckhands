import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { request, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, test } from 'vitest';
import { openDatabase, type Database } from '../src/database.ts';
import { EventLog } from '../src/events.ts';
import { createWebServer } from '../src/http.ts';
import type { Workspace } from '../src/workspace.ts';

const KEY = 'k'.repeat(43);
let dir: string;
let db: Database;
let events: EventLog;
let server: Server;
let port: number;
let calls: unknown[][];

/** Only what these tests use. The real one is covered by its own tests. */
const fakeWorkspace = () => ({
  events,
  state: () => ({ lastEvent: events.last() }),
  sendFromOwner: (input: unknown) => { calls.push(['send', input]); },
  putIntoFolder: async (id: string, commit: string) => { calls.push(['put', id, commit]); },
  deleteTask: async (id: string) => { calls.push(['delete', id]); },
  deleteMessages: (ids: string[]) => { calls.push(['delete messages', ids]); },
  deleteChatMessages: (chat: string) => { calls.push(['delete chat', chat]); },
  cancelTask: async (id: string) => { if (id === 'bad') throw new Error('There is no task bad'); calls.push(['cancel', id]); },
  messages: { markRead: (who: string, ids: string[]) => { calls.push(['read', who, ids]); } },
  patch: async (...given: unknown[]) => { calls.push(['patch', ...given]); return 'the patch'; },
  use: async (...given: unknown[]) => { calls.push(['use', ...given]); },
  tasks: { approvePlan: (id: string, input: unknown) => { calls.push(['approve', id, input]); return { id }; } },
}) as unknown as Workspace;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'http-'));
  db = openDatabase(join(dir, 'app.sqlite'));
  events = new EventLog(db);
  calls = [];
  mkdirSync(join(dir, 'web/assets'), { recursive: true });
  writeFileSync(join(dir, 'web/index.html'), '<title>Agents</title>');
  writeFileSync(join(dir, 'web/assets/app.js'), 'app()');
  writeFileSync(join(dir, 'secret.txt'), 'outside');
  server = createWebServer(fakeWorkspace(), { key: KEY, webFolder: join(dir, 'web') });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  port = (server.address() as AddressInfo).port;
});
afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => { server.close(resolve); });
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

type Options = { method?: string; headers?: Record<string, string>; body?: string };
const raw = (path: string, { method = 'GET', headers = {}, body }: Options = {}) => new Promise<IncomingMessage>((resolve, reject) => {
  const r = request({ port, host: '127.0.0.1', path, method, headers }, resolve);
  r.on('error', reject);
  r.end(body);
});
const text = async (response: IncomingMessage) => { let all = ''; for await (const chunk of response) all += chunk; return all; };
const cookie = { cookie: `agents_platform=${KEY}` };
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  raw(path, { method: 'POST', body: JSON.stringify(body), headers: { ...cookie, 'content-type': 'application/json', origin: `http://127.0.0.1:${port}`, ...headers } });
const approve = { team: [{ name: 'qa', job: 'Test', reviewer: true }], maxAgents: 1, version: 2 };

test('without the key, nothing can be read or done', async () => {
  for (const path of ['/', '/api/state', '/api/events', '/assets/app.js']) expect([path, (await raw(path)).statusCode]).toEqual([path, 401]);
  expect((await post('/api/tasks/csv/approve', approve, { cookie: 'agents_platform=wrong' })).statusCode).toBe(401);
  expect(calls).toEqual([]);
});

test('the link with the key signs this browser in, and removes the key from the address', async () => {
  const response = await raw(`/?key=${KEY}`);
  expect(response.statusCode).toBe(303);
  expect(response.headers.location).toBe('/');
  expect(response.headers['set-cookie']?.[0]).toMatch(/HttpOnly; SameSite=Strict/);
  expect((await raw('/?key=wrong')).statusCode).toBe(401);
});

test('another website can’t use the owner’s browser to act', async () => {
  expect((await post('/api/tasks/csv/approve', approve, { origin: 'https://evil.example' })).statusCode).toBe(403);
  expect((await post('/api/tasks/csv/approve', approve, { 'content-type': 'text/plain' })).statusCode).toBe(415);
  expect((await raw('/api/state', { headers: { ...cookie, host: 'evil.example' } })).statusCode).toBe(403);
  expect((await raw('/api/state', { headers: { ...cookie, host: `host.docker.internal:${port}` } })).statusCode).toBe(403);
  expect(calls).toEqual([]);
});

test('the owner’s actions reach the workspace', async () => {
  expect((await post('/api/chats/csv/messages', { id: 'o1', text: '@qa hi', now: false })).statusCode).toBe(200);
  expect((await post('/api/tasks/csv/approve', approve)).statusCode).toBe(200);
  expect(calls).toEqual([['send', { chat: 'csv', id: 'o1', text: '@qa hi', now: false }], ['approve', 'csv', approve]]);
});

test('input that makes no sense is refused with a reason', async () => {
  const response = await post('/api/tasks/csv/approve', { team: 'everyone' });
  expect(response.statusCode).toBe(400);
  expect(JSON.parse(await text(response)).error).toMatch(/team/);
  expect((await raw('/api/chats/csv/messages', { method: 'POST', body: '{nope', headers: { ...cookie, 'content-type': 'application/json' } })).statusCode).toBe(400);
  expect((await post('/api/chats/csv/messages', { id: 'o1', text: 'x'.repeat(2_000_000), now: false })).statusCode).toBe(413);
  expect(calls).toEqual([]);
});

test('a refused action explains itself', async () => {
  const response = await post('/api/tasks/bad/cancel', {});
  expect([response.statusCode, JSON.parse(await text(response))]).toEqual([409, { error: 'There is no task bad' }]);
});

test('live updates start with everything that was missed, then continue', async () => {
  const seen = events.publish('message', { id: 'm1' });
  events.publish('message', { id: 'm2' });
  const response = await raw(`/api/events?after=${seen.seq}`, { headers: cookie });
  expect(response.headers['content-type']).toBe('text/event-stream');
  let received = '';
  response.on('data', (chunk) => { received += chunk; });
  await expect.poll(() => received).toContain('"m2"');
  events.publish('message', { id: 'm3' });
  await expect.poll(() => received).toContain('"m3"');
  expect(received).not.toContain('"m1"');
  expect([...received.matchAll(/^id: (\d+)$/gm)].map((m) => Number(m[1]))).toEqual([seen.seq + 1, seen.seq + 2]);
});

test('after a lost connection, the browser’s own marker decides where to continue', async () => {
  events.publish('message', { id: 'm1' });
  const seen = events.publish('message', { id: 'm2' });
  events.publish('message', { id: 'm3' });
  const response = await raw('/api/events?after=0', { headers: { ...cookie, 'last-event-id': String(seen.seq) } });
  let received = '';
  response.on('data', (chunk) => { received += chunk; });
  await expect.poll(() => received).toContain('"m3"');
  expect(received).not.toContain('"m2"');
});

test('a screen that was away for too long is told to reload', async () => {
  for (let i = 0; i < 5; i++) events.publish('message', { id: `m${i}` });
  events.prune(2);
  const response = await raw('/api/events?after=1', { headers: cookie });
  let received = '';
  response.on('data', (chunk) => { received += chunk; });
  await expect.poll(() => received).toContain('event: reload');
});

test('the screen is served, and nothing outside its folder', async () => {
  expect(await text(await raw('/', { headers: cookie }))).toContain('<title>Agents</title>');
  expect(await text(await raw('/tasks/csv', { headers: cookie }))).toContain('<title>Agents</title>');
  const script = await raw('/assets/app.js', { headers: cookie });
  expect([script.headers['content-type'], await text(script)]).toEqual(['text/javascript; charset=utf-8', 'app()']);
  for (const path of ['/../secret.txt', '/%2e%2e/secret.txt', '/assets/..%2f..%2fsecret.txt']) expect(await text(await raw(path, { headers: cookie }))).not.toContain('outside');
});

test('the agents’ pictures are served as pictures, or the browser would refuse them', async () => {
  writeFileSync(join(dir, 'web/assets/qa.webp'), 'picture');
  const response = await raw('/assets/qa.webp', { headers: cookie });
  expect(response.headers['content-type']).toBe('image/webp');
  response.resume();
});

test('the page may only load its own scripts and can’t be put inside another page', async () => {
  const policy = (await raw('/', { headers: cookie })).headers['content-security-policy'];
  expect(policy).toContain("default-src 'self'");
  expect(policy).toContain("frame-ancestors 'none'");
});

test('reading marks exactly the messages that were seen, and only the owner’s', async () => {
  expect((await post('/api/inbox/read', { ids: ['m2'] })).statusCode).toBe(200);
  expect(calls).toEqual([['read', 'owner', ['m2']]]);
});

test('a plan can’t be approved without saying which version', async () => {
  const { version: _, ...rest } = approve;
  expect((await post('/api/tasks/csv/approve', rest)).statusCode).toBe(400);
});

test('a change is read between two exact commits, and nothing else is passed on to Git', async () => {
  const [from, to] = ['a'.repeat(40), 'b'.repeat(40)];
  expect(JSON.parse(await text(await raw(`/api/tasks/csv/patch?file=a.ts&from=${from}&to=${to}`, { headers: cookie })))).toEqual({ patch: 'the patch' });
  expect(calls).toEqual([['patch', 'csv', 'a.ts', from, to]]);
  for (const bad of ['', 'main', '--output=x']) expect((await raw(`/api/tasks/csv/patch?file=a.ts&from=${bad}&to=${to}`, { headers: cookie })).statusCode).toBe(400);
});

test('model and effort are checked before they are used', async () => {
  const post = (body: object) => raw('/api/agents/use', { method: 'POST', headers: { ...cookie, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  expect((await post({ agents: ['p/main'], model: 'opus', effort: 'high' })).statusCode).toBe(200);
  expect(calls).toEqual([['use', ['p/main'], { model: 'opus', effort: 'high' }]]);
  expect((await post({ agents: ['p/main'], model: 'opus', effort: 'extreme' })).statusCode).toBe(400);
});

test('tasks and messages can be deleted, but only with the key and with IDs', async () => {
  for (const [path, body] of [['tasks/csv/delete', {}], ['messages/delete', { ids: ['m1'] }], ['chats/shop/delete-messages', {}]] as const) {
    expect([path, (await post(`/api/${path}`, body, { cookie: 'agents_platform=wrong' })).statusCode]).toEqual([path, 401]);
    expect([path, (await post(`/api/${path}`, body)).statusCode]).toEqual([path, 200]);
  }
  expect((await post('/api/messages/delete', { ids: [] })).statusCode).toBe(400);
  expect(calls).toEqual([['delete', 'csv'], ['delete messages', ['m1']], ['delete chat', 'shop']]);
});

test('work goes into the folder only for an exact commit', async () => {
  const commit = 'c'.repeat(40);
  expect((await post('/api/tasks/csv/put-into-folder', {})).statusCode).toBe(400);
  expect((await post('/api/tasks/csv/put-into-folder', { commit: 'main' })).statusCode).toBe(400);
  expect((await post('/api/tasks/csv/put-into-folder', { commit })).statusCode).toBe(200);
  expect(calls).toEqual([['put', 'csv', commit]]);
});
