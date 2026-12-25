// Answers the real Claude Code in place of Claude, so tests need no login.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

type Block = { type: string; name?: string; input?: Record<string, unknown>; text?: string; content?: unknown };
export type Conversation = {
  /** The agent's own instructions. */
  system: string;
  /** Everything it was told, including the results of its tools. */
  heard: string;
  used: { tool: string; input: Record<string, unknown> }[];
  model: string;
  effort: string | undefined;
};
/** What "Claude" does next: use a tool, or end its turn with these words. */
export type Next = { tool: string; input: Record<string, unknown> } | string;

export async function startPretendModel(next: (conversation: Conversation) => Next) {
  let count = 0;
  const server = createServer(async (request, response) => {
    let sent = '';
    for await (const chunk of request) sent += chunk;
    if (!request.url!.startsWith('/v1/messages') || request.url!.includes('count_tokens')) {
      return void response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
    }
    const body = JSON.parse(sent) as { model: string; output_config?: { effort?: string }; system?: unknown; tools?: { name: string }[]; messages: { role: string; content: string | Block[] }[] };
    // Claude Code also asks small things on the side, such as a title for the conversation.
    const isAgent = body.tools?.some((tool) => tool.name === 'Bash') ?? false;
    const blocks = body.messages.flatMap((m) => (typeof m.content === 'string' ? [{ type: 'text', text: m.content, role: m.role }] : m.content.map((block) => ({ ...block, role: m.role }))));
    const heard = blocks.filter((b) => b.role === 'user').map((b) => b.text ?? (typeof b.content === 'string' ? b.content : JSON.stringify(b.content ?? ''))).join('\n');
    const used = blocks.flatMap((b) => (b.type === 'tool_use' ? [{ tool: b.name!, input: b.input! }] : []));
    const what = isAgent ? next({ system: JSON.stringify(body.system ?? ''), heard, used, model: body.model, effort: body.output_config?.effort }) : 'Title';

    const event = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
    const isText = typeof what === 'string';
    count += 1;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    event('message_start', { message: { id: `msg_${count}`, type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } });
    event('content_block_start', { index: 0, content_block: isText ? { type: 'text', text: '' } : { type: 'tool_use', id: `toolu_${Date.now()}${count}`, name: what.tool, input: {} } });
    event('content_block_delta', { index: 0, delta: isText ? { type: 'text_delta', text: what } : { type: 'input_json_delta', partial_json: JSON.stringify(what.input) } });
    event('content_block_stop', { index: 0 });
    event('message_delta', { delta: { stop_reason: isText ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } });
    event('message_stop', {});
    response.end();
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address() as AddressInfo;
  return {
    /** For the environment of a session. */
    environment: { ANTHROPIC_BASE_URL: `http://host.docker.internal:${port}`, ANTHROPIC_API_KEY: 'pretend' },
    stop: () => { server.closeAllConnections(); server.close(); },
  };
}
