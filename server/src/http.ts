import { timingSafeEqual } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { extname, join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { EFFORTS } from './agents.ts';
import type { AppEvent } from './events.ts';
import type { Workspace } from './workspace.ts';

const MAX_BODY = 1_000_000;
const COOKIE = 'agents_platform';
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.webp': 'image/webp', '.woff2': 'font/woff2', '.json': 'application/json',
};

class Refusal extends Error {
  readonly status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

type Input = { params: Record<string, string>; query: URLSearchParams; body: unknown };
type Route = { method: 'GET' | 'POST'; path: string[]; run: (input: Input) => unknown };

const choice = z.object({ model: z.string().nullable(), effort: z.enum(EFFORTS).nullable() });
const member = z.object({ name: z.string(), job: z.string(), reviewer: z.boolean(), ...choice.partial().shape });
const prompt = z.object({ job: z.string(), files: z.string(), workWith: z.string(), doneWhen: z.string() });
const commands = z.object({ setup: z.array(z.string()), checks: z.array(z.string()) });
const agentId = z.object({ agent: z.string() });
const commitId = z.string().regex(/^[0-9a-f]{40}$/, 'This is not a commit');
const between = z.object({ file: z.string(), from: commitId, to: commitId });

function routesOf(workspace: Workspace): Route[] {
  const get = (path: string, run: (input: Input) => unknown): Route => ({ method: 'GET', path: path.split('/'), run });
  const post = <T>(path: string, schema: z.ZodType<T>, run: (body: T, params: Record<string, string>) => unknown): Route =>
    ({ method: 'POST', path: path.split('/'), run: ({ body, params }) => run(schema.parse(body), params) });
  const nothing = z.object({});
  return [
    get('state', () => workspace.state()),
    get('chats/:chat/messages', ({ params }) => workspace.messages.inChat(params.chat!)),
    post('chats/:chat/messages', z.object({ id: z.string().min(1).max(100), text: z.string().trim().min(1), now: z.boolean() }),
      (body, { chat }) => workspace.sendFromOwner({ ...body, chat: chat! })),
    post('chats/:chat/delete-messages', nothing, (_, { chat }) => workspace.deleteChatMessages(chat!)),
    post('messages/delete', z.object({ ids: z.array(z.string()).min(1).max(1000) }), ({ ids }) => workspace.deleteMessages(ids)),
    get('chats/:chat/commands', ({ params }) => workspace.commandsIn(params.chat!)),
    post('inbox/read', z.object({ ids: z.array(z.string()).max(1000) }), ({ ids }) => workspace.messages.markRead('owner', ids)),
    get('inbox', ({ query }) => workspace.messages.inbox(query.get('of') ?? 'owner').slice(0, 200)),
    get('activity', ({ query }) => workspace.activity.of(query.get('agent') ?? '')),

    post('projects/:id/prepare', nothing, (_, { id }) => workspace.prepareProject(id!)),
    post('projects/:id/commands', commands, (body, { id }) => workspace.setCommands(id!, body)),
    // Names only: values that were saved are never sent back to the screen.
    get('projects/:id/values', ({ params }) => Object.keys(workspace.projectValues(params.id!))),
    post('projects/:id/values', z.record(z.string(), z.string().nullable()), (changes, { id }) => {
      const values = Object.entries({ ...workspace.projectValues(id!), ...changes }).filter((entry): entry is [string, string] => entry[1] !== null);
      workspace.setProjectValues(id!, Object.fromEntries(values));
    }),
    post('projects/:id/tasks', z.object({ request: z.string().trim().min(1) }), ({ request }, { id }) => workspace.startTask(id!, request)),

    post('tasks/:id/approve', z.object({ team: z.array(member), maxAgents: z.number().int().min(0).max(20), version: z.number().int() }), (body, { id }) => workspace.tasks.approvePlan(id!, body)),
    get('tasks/:id/prompts/:name', ({ params }) => workspace.tasks.promptVersions(params.id!, params.name!)),
    post('tasks/:id/prompts/:name', prompt, (body, { id, name }) => workspace.tasks.editPrompt(id!, name!, body)),
    post('tasks/:id/start', z.object({ names: z.array(z.string()).optional() }), ({ names }, { id }) => workspace.tasks.startAgents(id!, names)),
    post('tasks/:id/agents', z.object({ description: z.string().trim().min(1) }), ({ description }, { id }) => workspace.tasks.askForAgent(id!, description)),
    post('tasks/:id/agent-requests/:name', z.object({ yes: z.boolean() }), ({ yes }, { id, name }) => workspace.tasks.answerAgentRequest(id!, name!, yes)),
    post('tasks/:id/cancel', nothing, (_, { id }) => workspace.cancelTask(id!)),
    post('tasks/:id/delete', nothing, (_, { id }) => workspace.deleteTask(id!)),
    post('tasks/:id/keep-trying', nothing, (_, { id }) => workspace.keepTrying(id!)),
    post('tasks/:id/open-anyway', nothing, (_, { id }) => workspace.delivery.openAnyway(id!)),
    post('tasks/:id/allow-automation-files', z.object({ commit: z.string() }), ({ commit }, { id }) => workspace.delivery.allowAutomationFiles(id!, commit)),

    get('tasks/:id/pull-request', ({ params }) => workspace.pullRequestPage(params.id!)),
    get('tasks/:id/patch', async ({ params, query }) => {
      const { file, from, to } = between.parse(Object.fromEntries(query));
      return { patch: await workspace.patch(params.id!, file, from, to) };
    }),
    post('tasks/:id/seen', z.object({ commit: z.string() }), ({ commit }, { id }) => workspace.delivery.markSeen(id!, commit)),
    post('tasks/:id/put-into-folder', z.object({ commit: commitId }), ({ commit }, { id }) => workspace.putIntoFolder(id!, commit)),
    post('tasks/:id/forward-comment', z.object({ comment: z.string() }), ({ comment }, { id }) => workspace.watcher.forward(id!, comment)),

    post('agents/pause', agentId, ({ agent }) => workspace.pause(agent)),
    post('agents/resume', agentId, ({ agent }) => workspace.resume(agent)),
    post('agents/stop', agentId, ({ agent }) => workspace.stop(agent)),
    post('agents/reviewer', agentId.extend({ reviewer: z.boolean() }), ({ agent, reviewer }) => workspace.setReviewer(agent, reviewer)),
    post('agents/use', choice.partial().extend({ agents: z.array(z.string()).min(1) }), ({ agents, ...change }) => workspace.use(agents, change)),
    post('agents/clear', agentId, ({ agent }) => workspace.clear(agent)),
    get('agents/details', ({ query }) => workspace.agentDetails(query.get('agent') ?? '')),
    post('agents/resume-all', nothing, () => workspace.resumeAll()),
  ];
}

/**
 * Serves the screen and takes the owner's actions. Containers can reach services on
 * this Mac, so listening only locally is not enough: every request needs the key.
 */
export function createWebServer(workspace: Workspace, { key, webFolder }: { key: string; webFolder: string }): Server {
  const routes = routesOf(workspace);
  return createServer((request, response) => {
    response.setHeader('content-security-policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    response.setHeader('x-content-type-options', 'nosniff');
    response.setHeader('referrer-policy', 'no-referrer');
    response.setHeader('cache-control', 'no-store');
    handle(request, response).catch((error) => {
      const [status, message] = error instanceof Refusal ? [error.status, error.message]
        : error instanceof z.ZodError ? [400, error.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ')]
          // The workspace refused, and says why in words meant for the owner.
          : [409, error instanceof Error ? error.message : String(error)];
      if (response.headersSent) response.destroy();
      else sendJson(response, status, { error: message });
    });
  });

  async function handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const host = request.headers.host ?? '';
    // Another name for this address would mean a website or a container is asking.
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) throw new Refusal(403, 'Open the app at 127.0.0.1');
    const url = new URL(request.url ?? '/', `http://${host}`);
    if (request.method === 'GET' && url.pathname === '/' && url.searchParams.has('key')) {
      if (!isKey(url.searchParams.get('key')!)) throw new Refusal(401, 'This link is not valid');
      response.writeHead(303, { location: '/', 'set-cookie': `${COOKIE}=${key}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict` }).end();
      return;
    }
    const cookie = request.headers.cookie?.split(/;\s*/).find((c) => c.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
    if (!cookie || !isKey(cookie)) throw new Refusal(401, 'Open the app with the command "agents" in your project folder');
    const { origin } = request.headers;
    if (origin && origin !== `http://${host}`) throw new Refusal(403, 'Requests from other websites are not allowed');

    if (url.pathname === '/api/events' && request.method === 'GET') return stream(request, response, url);
    if (url.pathname.startsWith('/api/')) return api(request, response, url);
    if (request.method !== 'GET') throw new Refusal(405, 'Not allowed');
    return file(response, url.pathname);
  }

  function isKey(given: string): boolean {
    const [a, b] = [Buffer.from(given), Buffer.from(key)];
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async function api(request: IncomingMessage, response: ServerResponse, url: URL): Promise<void> {
    const parts = url.pathname.slice('/api/'.length).split('/').map(decode);
    for (const route of routes) {
      if (route.method !== request.method || route.path.length !== parts.length) continue;
      if (!route.path.every((part, i) => part.startsWith(':') || part === parts[i])) continue;
      const params = Object.fromEntries(route.path.flatMap((part, i) => (part.startsWith(':') ? [[part.slice(1), parts[i]!]] : [])));
      const body = route.method === 'POST' ? await readJson(request) : undefined;
      return sendJson(response, 200, await route.run({ params, query: url.searchParams, body }) ?? null);
    }
    throw new Refusal(404, 'There is nothing here');
  }

  function stream(request: IncomingMessage, response: ServerResponse, url: URL): void {
    const after = Number(request.headers['last-event-id'] ?? url.searchParams.get('after') ?? 0) || 0;
    response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'keep-alive' });
    const send = ({ seq, kind, data }: AppEvent) => response.write(`id: ${seq}\ndata: ${JSON.stringify({ seq, kind, data })}\n\n`);
    response.write('retry: 1000\n\n');
    // No other work can happen in between, so nothing is missed or sent twice.
    const missed = workspace.events.after(after);
    if (after > 0 && missed[0] && missed[0].seq > after + 1) response.write('event: reload\ndata: {}\n\n');
    else missed.forEach(send);
    const leave = workspace.events.listen(send);
    const pulse = setInterval(() => response.write(': still here\n\n'), 20_000);
    response.on('close', () => { leave(); clearInterval(pulse); });
  }

  async function file(response: ServerResponse, pathname: string): Promise<void> {
    const wanted = resolve(join(webFolder, decode(pathname)));
    const isInside = wanted.startsWith(resolve(webFolder) + sep);
    const content = isInside && extname(wanted) ? await readFile(wanted).catch(() => undefined) : undefined;
    if (content) return void response.writeHead(200, { 'content-type': TYPES[extname(wanted)] ?? 'application/octet-stream' }).end(content);
    // Every other address is a place inside the app.
    const page = await readFile(join(webFolder, 'index.html')).catch(() => { throw new Refusal(500, 'The screen has not been built. Run "pnpm build"'); });
    response.writeHead(200, { 'content-type': TYPES['.html'] }).end(page);
  }
}

function decode(part: string): string {
  try { return decodeURIComponent(part); }
  catch { throw new Refusal(400, 'This address is not valid'); }
}

async function readJson(request: IncomingMessage): Promise<unknown> {
  // Other websites can't send this type without asking first, and we never say yes.
  if (!request.headers['content-type']?.startsWith('application/json')) throw new Refusal(415, 'Send JSON');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new Refusal(413, 'This is too long');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Refusal(400, 'This is not valid JSON'); }
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
}
