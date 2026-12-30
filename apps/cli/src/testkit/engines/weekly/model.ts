import http from 'node:http';
import { setTimeout as sleep } from 'node:timers/promises';

/** What the pretend model does with one request. */
export type Step = Readonly<{
  thinking?: string; text?: string;
  tool?: Readonly<{ name: string; input: unknown; id?: string; namespace?: string }>;
  /** Several calls in one answer. */
  tools?: readonly Readonly<{ name: string; input: unknown; id?: string; namespace?: string }>[];
  /** Anthropic stop_reason; the Responses writer maps max_tokens to incomplete. */
  stop?: string;
  input?: number; output?: number;
  status?: number; headers?: Record<string, string>; body?: unknown;
  /** Break the connection: before any byte, or after the text. */
  drop?: 'before' | 'middle';
  /** Hold the answer open after its text until this resolves. */
  hold?: Promise<unknown>;
  /** An error inside the running stream. */
  streamError?: unknown;
  /** Raw output items for the Responses protocol. */
  items?: readonly object[];
  /** The text in pieces of this many characters, without a pause. */
  chunk?: number;
  /** Words sent one by one with this pause. */
  paceMs?: number;
}>;
export type ModelRequest = Readonly<{ at: number; n: number; path: string; model: string; messages: readonly any[]; tools: readonly string[]; body: any; headers: http.IncomingHttpHeaders; side: boolean; aborted: { at?: number } }>;

const id = (kind: string) => `${kind}_${Math.random().toString(36).slice(2, 12)}`;
export const lastText = (r: ModelRequest) => {
  const last = [...r.messages].reverse().find(m => m.role === 'user' || m.type === 'function_call_output' || m.type === 'custom_tool_call_output');
  return JSON.stringify(last?.content ?? last?.output ?? '');
};

/** A pretend Anthropic Messages, OpenAI Responses, Chat Completions and Gemini server on loopback. */
export async function startModel() {
  const requests: ModelRequest[] = [];
  const other: string[] = [];
  let answer: (r: ModelRequest) => Step | Promise<Step> = () => ({ text: 'Hello from the pretend model.' });
  let verdict: string | null = '<block>no</block>';
  const t0 = Date.now();
  const server = http.createServer((q, r) => {
    const chunks: Buffer[] = [];
    q.on('data', c => chunks.push(c));
    q.on('end', () => void handle(q, r, Buffer.concat(chunks)).catch(error => { other.push(`ERROR ${error}`); r.destroy(); }));
  });
  async function handle(q: http.IncomingMessage, r: http.ServerResponse, raw: Buffer) {
    const path = q.url!.split('?')[0]!;
    let body: any = null;
    try { body = raw.length ? JSON.parse(raw.toString()) : null; } catch { body = raw.toString('latin1').slice(0, 200); }
    const json = (status: number, value: unknown, headers = {}) => { r.writeHead(status, { 'content-type': 'application/json', ...headers }); r.end(JSON.stringify(value)); };
    if (path.endsWith('/count_tokens')) return json(200, { input_tokens: 100 });
    const kind = q.method !== 'POST' ? null : path.endsWith('/messages') ? 'anthropic' : path.endsWith('/responses') ? 'responses' : path.endsWith('/chat/completions') ? 'chat'
      : /:(stream)?[gG]enerateContent$/.test(path) ? 'gemini' : /\/responses\/compact$/.test(path) ? 'compact' : null;
    if (!kind) { other.push(`${Date.now() - t0} ${q.method} ${q.url} ${q.headers.upgrade ?? ''}`); return json(404, { error: { type: 'not_found_error', message: 'pretend server: unknown route' } }); }
    const messages = body.messages ?? body.input ?? body.contents ?? [];
    // Codex's code mode puts its tools into an input item.
    const listed = [...(body.tools ?? []), ...messages.flatMap((m: any) => m?.type === 'additional_tools' ? m.tools.flatMap((t: any) => t.tools ?? [t]) : [])];
    const tools = listed.flatMap((t: any) => t.functionDeclarations?.map((f: any) => f.name) ?? [t.name ?? t.function?.name ?? t.type]);
    const aborted: { at?: number } = {};
    const request: ModelRequest = { at: Date.now() - t0, n: requests.length + 1, path, model: body.model ?? path, messages, tools, body, headers: q.headers, side: tools.length === 0 || tools.length === 1 && /title/.test(tools[0]), aborted };
    r.on('close', () => { if (!r.writableEnded) aborted.at = Date.now() - t0; });
    requests.push(request);
    // Claude's Auto asks the model whether a command may run; verdict null leaves that to the script (a gateway without an answer).
    // A model never answers at once; without this pause the program's events pile up in a way no person ever meets.
    if (tools.length && !process.env.NOPAUSE) await sleep(300);
    const step = verdict && /security monitor for autonomous/.test(JSON.stringify(body.system ?? '')) ? { text: verdict } : await answer(request);
    if (step.drop === 'before') return void q.socket.destroy();
    if (step.status) return json(step.status, step.body ?? { type: 'error', error: { type: 'api_error', message: 'pretend error' } }, { 'request-id': id('req'), ...step.headers });
    const stream = kind === 'gemini' ? /stream/i.test(path) : kind !== 'compact' && body.stream === true;
    const send = (event: string | null, data: unknown) => { if (stream && !r.destroyed) r.write(`${event ? `event: ${event}\n` : ''}data: ${JSON.stringify(data)}\n\n`); };
    const input = step.input ?? 1000; const output = step.output ?? 20;
    if (stream) r.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'request-id': id('req') });
    const words = (text: string) => step.chunk ? text.match(new RegExp(`[\\s\\S]{1,${step.chunk}}`, 'g')) ?? [] : step.paceMs ? text.match(/\S+\s*/g) ?? [] : [text];
    const middle = async () => {
      if (step.hold) await step.hold;
      if (step.drop === 'middle') { await sleep(600); q.socket.destroy(); return true; } // let the half answer arrive first
      if (step.streamError) { send('error', step.streamError); r.end(); return true; }
      return false;
    };
    if (kind === 'anthropic') {
      const content: any[] = [];
      const stop = step.stop ?? (step.tool || step.tools ? 'tool_use' : 'end_turn');
      const usage = { input_tokens: input, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 1 };
      const message = { id: id('msg'), type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage };
      send('message_start', { type: 'message_start', message });
      let index = 0;
      const block = async (start: any, deltas: any[], done: any) => {
        content.push(done);
        send('content_block_start', { type: 'content_block_start', index, content_block: start });
        for (const delta of deltas) { send('content_block_delta', { type: 'content_block_delta', index, delta }); if (step.paceMs) await sleep(step.paceMs); }
      };
      const close = () => send('content_block_stop', { type: 'content_block_stop', index: index++ });
      if (step.thinking) { await block({ type: 'thinking', thinking: '', signature: '' }, [{ type: 'thinking_delta', thinking: step.thinking }, { type: 'signature_delta', signature: 'sig' }], { type: 'thinking', thinking: step.thinking, signature: 'sig' }); close(); }
      if (step.text !== undefined) {
        await block({ type: 'text', text: '' }, words(step.text).map(text => ({ type: 'text_delta', text })), { type: 'text', text: step.text });
        if (await middle()) return;
        close();
      } else if (await middle()) return;
      for (const t of step.tools ?? (step.tool ? [step.tool] : [])) {
        const tool = { type: 'tool_use', id: t.id ?? id('toolu'), name: t.name, input: t.input };
        await block({ ...tool, input: {} }, [{ type: 'input_json_delta', partial_json: JSON.stringify(t.input) }], tool); close();
      }
      send('message_delta', { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { ...usage, output_tokens: output } });
      send('message_stop', { type: 'message_stop' });
      if (stream) r.end(); else json(200, { ...message, content, stop_reason: stop, usage: { ...usage, output_tokens: output } });
    } else if (kind === 'responses') {
      const response = { id: id('resp'), object: 'response', created_at: Math.floor(Date.now() / 1000), status: 'in_progress', model: body.model, output: [] as any[] };
      send('response.created', { type: 'response.created', response });
      if (step.thinking) {
        const item = { type: 'reasoning', id: id('rs'), summary: [{ type: 'summary_text', text: step.thinking }], encrypted_content: 'x' };
        send('response.output_item.added', { type: 'response.output_item.added', output_index: response.output.length, item: { ...item, summary: [] } });
        send('response.reasoning_summary_part.added', { type: 'response.reasoning_summary_part.added', item_id: item.id, summary_index: 0, part: { type: 'summary_text', text: '' } });
        send('response.reasoning_summary_text.delta', { type: 'response.reasoning_summary_text.delta', item_id: item.id, summary_index: 0, delta: step.thinking });
        send('response.output_item.done', { type: 'response.output_item.done', output_index: response.output.length, item }); response.output.push(item);
      }
      if (step.text !== undefined) {
        const item = { type: 'message', id: id('msg'), role: 'assistant', content: [{ type: 'output_text', text: step.text, annotations: [] }] };
        send('response.output_item.added', { type: 'response.output_item.added', output_index: response.output.length, item: { ...item, content: [] } });
        send('response.content_part.added', { type: 'response.content_part.added', item_id: item.id, output_index: 0, content_index: 0, part: { type: 'output_text', text: '' } });
        for (const delta of words(step.text)) { send('response.output_text.delta', { type: 'response.output_text.delta', item_id: item.id, output_index: response.output.length, content_index: 0, delta }); if (step.paceMs) await sleep(step.paceMs); }
        if (await middle()) return;
        send('response.output_item.done', { type: 'response.output_item.done', output_index: response.output.length, item }); response.output.push(item);
      } else if (await middle()) return;
      for (const item of step.items ?? []) { send('response.output_item.added', { type: 'response.output_item.added', output_index: response.output.length, item: { ...item, status: 'in_progress', result: undefined } }); send('response.output_item.done', { type: 'response.output_item.done', output_index: response.output.length, item }); response.output.push(item); }
      if (step.tool) {
        const raw = typeof step.tool.input === 'string';
        const item = raw ? { type: 'custom_tool_call', id: id('ctc'), call_id: step.tool.id ?? id('call'), name: step.tool.name, input: step.tool.input }
          : { type: 'function_call', id: id('fc'), call_id: step.tool.id ?? id('call'), name: step.tool.name, ...(step.tool.namespace ? { namespace: step.tool.namespace } : {}), arguments: JSON.stringify(step.tool.input) };
        send('response.output_item.added', { type: 'response.output_item.added', output_index: response.output.length, item: raw ? { ...item, input: '' } : { ...item, arguments: '' } });
        send('response.output_item.done', { type: 'response.output_item.done', output_index: response.output.length, item }); response.output.push(item);
      }
      const usage = { input_tokens: input, input_tokens_details: { cached_tokens: 0 }, output_tokens: output, output_tokens_details: { reasoning_tokens: 0 }, total_tokens: input + output };
      if (step.stop === 'max_tokens') send('response.incomplete', { type: 'response.incomplete', response: { ...response, status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' }, usage } });
      else if (step.stop?.startsWith('failed:')) send('response.failed', { type: 'response.failed', response: { ...response, status: 'failed', error: { code: step.stop.slice(7), message: `pretend ${step.stop.slice(7)}` } } });
      else send('response.completed', { type: 'response.completed', response: { ...response, status: 'completed', usage } });
      if (stream) r.end(); else json(200, { ...response, status: 'completed', usage });
    } else if (kind === 'compact') {
      json(200, { output: [{ type: 'compaction', encrypted_content: 'x' }] });
    } else if (kind === 'chat') {
      const base = { id: id('chat'), object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model: body.model };
      const chunk = (delta: object, finish: string | null = null, extra = {}) => send(null, { ...base, choices: [{ index: 0, delta, finish_reason: finish }], ...extra });
      chunk({ role: 'assistant', content: '' });
      if (step.text !== undefined) for (const content of words(step.text)) { chunk({ content }); if (step.paceMs) await sleep(step.paceMs); }
      if (await middle()) return;
      (step.tools ?? (step.tool ? [step.tool] : [])).forEach((t, index) => chunk({ tool_calls: [{ index, id: t.id ?? id('call'), type: 'function', function: { name: t.name, arguments: JSON.stringify(t.input) } }] }));
      const finish = step.stop === 'max_tokens' ? 'length' : step.tool || step.tools ? 'tool_calls' : 'stop';
      const usage = { prompt_tokens: input, completion_tokens: output, total_tokens: input + output };
      chunk({}, finish, { usage });
      if (stream) { r.write('data: [DONE]\n\n'); r.end(); }
      else json(200, { ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: step.text ?? '' }, finish_reason: finish }], usage });
    } else {
      const parts = [...(step.text === undefined ? [] : [{ text: step.text }]), ...(step.tools ?? (step.tool ? [step.tool] : [])).map(t => ({ functionCall: { name: t.name, args: t.input } }))];
      const value = { candidates: [{ index: 0, content: { role: 'model', parts }, finishReason: step.stop === 'max_tokens' ? 'MAX_TOKENS' : 'STOP' }], usageMetadata: { promptTokenCount: input, candidatesTokenCount: output, totalTokenCount: input + output }, modelVersion: body.model };
      if (stream) { if (step.text !== undefined && step.hold) { send(null, { candidates: [{ index: 0, content: { role: 'model', parts: [{ text: step.text }] } }] }); if (await middle()) return; send(null, { ...value, candidates: [{ ...value.candidates[0], content: { role: 'model', parts: parts.slice(1) } }] }); } else { if (await middle()) return; send(null, value); } r.end(); } else json(200, value);
    }
  }
  // Codex tries a WebSocket first for the built-in OpenAI provider.
  server.on('upgrade', (q, socket) => { other.push(`${Date.now() - t0} UPGRADE ${q.url}`); socket.end('HTTP/1.1 426 Upgrade Required\r\ncontent-length: 0\r\n\r\n'); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as { port: number }).port;
  return { url: `http://127.0.0.1:${port}`, port, requests, other, t0, set answer(next: typeof answer) { answer = next; }, set verdict(next: string | null) { verdict = next; },
    /** The requests that carry tools: the conversation itself, without titles and summaries. */
    get main() { return requests.filter(r => !r.side); },
    close: () => { server.closeAllConnections(); server.close(); } };
}
export type Model = Awaited<ReturnType<typeof startModel>>;

const TEMPLATE = ['## Objective', '- count', '## Important Details', '- (none)', '## Requirements', '- (none)', '## Decisions', '- (none)', '## Work State', '### Completed', '- (none)', '### Active', '- (none)', '### Blocked', '- (none)', '## Next Move', '1. (none)', '## Relevant Files', '- (none)', '## Important Context', '- THESUMMARY'].join('\n');
/** The program asks the model to shorten the conversation; null for every other request. */
export function summary(r: ModelRequest): Step | null {
  const last = r.messages.at(-1);
  if (/"compaction/.test(JSON.stringify(last ?? '')) && r.path.includes('responses')) return { items: [{ type: 'compaction', id: 'cmp_1', encrypted_content: 'THESUMMARY' }] };
  const words = JSON.stringify([last?.content ?? '', String(JSON.stringify(r.body.system ?? '')).slice(0, 400)]).replace(/<system-reminder>.*?<\/system-reminder>/gs, '');
  return /summarize the conversation|(create|write|provide|produce) an? [a-z, ]{0,40}summary/i.test(words) ? { text: r.path.includes('responses') ? 'THESUMMARY' : `${TEMPLATE}\n<summary>THESUMMARY</summary>` } : null;
}
