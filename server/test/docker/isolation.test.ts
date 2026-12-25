// What an agent, which can do anything inside its container, can reach outside it.
import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { Containers } from '../../src/containers.ts';
import { openDatabase, type Database } from '../../src/database.ts';
import { EventLog } from '../../src/events.ts';
import { createWebServer } from '../../src/http.ts';
import type { Workspace } from '../../src/workspace.ts';

const project = `test-${randomBytes(4).toString('hex')}`;
const containers = new Containers({ memory: '1g' });
let dir: string;
let db: Database;
let server: Server;
let app: string;
let port: number;
const inside = async (...command: string[]) => containers.run(project, command, { timeoutMs: 20_000 });

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'isolation-'));
  db = openDatabase(join(dir, 'app.sqlite'));
  server = createWebServer({ events: new EventLog(db), state: () => ({ secret: 'the state' }) } as unknown as Workspace, { key: 'k'.repeat(43), webFolder: dir });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  port = (server.address() as AddressInfo).port;
  app = `http://host.docker.internal:${port}/api/state`;
  await containers.ensure(project);
}, 60_000);
afterAll(async () => {
  await containers.remove(project);
  server.closeAllConnections();
  server.close();
  db.close();
  rmSync(dir, { recursive: true, force: true });
}, 60_000);

test('an agent can reach the app over the network, but not use it', async () => {
  const plain = await inside('curl', '-s', '-m', '5', '-w', '%{http_code}', app);
  expect(plain.output).toMatch(/403$/);
  const forged = await inside('curl', '-s', '-m', '5', '-w', '%{http_code}', '-H', `Host: 127.0.0.1:${port}`, app);
  expect(forged.output).toMatch(/401$/);
  for (const answer of [plain, forged]) expect(answer.output).not.toContain('the state');
});

test('there is no GitHub or SSH login, and no way to control Docker', async () => {
  for (const path of ['/home/node/.ssh', '/home/node/.config/gh', '/home/node/.git-credentials', '/var/run/docker.sock']) {
    expect([path, (await inside('test', '-e', path)).code]).toEqual([path, 1]);
  }
  expect((await inside('git', 'config', '--get-all', 'credential.helper')).output).toBe('');
  expect((await inside('env')).output).not.toMatch(/token|secret|github/i);
});

test('nothing from the Mac is visible inside', async () => {
  const mounts = (await inside('cat', '/proc/mounts')).output;
  expect(mounts).not.toMatch(/\/Users|virtiofs|\/host_mnt/);
});
