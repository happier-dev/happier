import type { PluginServices } from '@happier-dev/plugin-sdk';
import type { PluginProcessHandle, PluginProcessOutput, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';

import { createUnavailablePluginServices } from '@/plugins/runtime/invocation/services/unavailable';
import { createCodexAgentRuntime } from '../../../../../packages/plugins/codex/src/agent/runtime/engine';
import { PLUGIN_MANIFEST as CODEX } from '../../../../../packages/plugins/codex/src/manifest';
import { CURSOR_CLOUD_ACCOUNT_SERVICE } from '../../../../../packages/plugins/cursor/src/agent/cloudIdentity';
import { createCursorAgentRuntime } from '../../../../../packages/plugins/cursor/src/agent/runtime/engine';
import { PLUGIN_MANIFEST as CURSOR } from '../../../../../packages/plugins/cursor/src/manifest';
import { createDevinCloudRuntime } from '../../../../../packages/plugins/devin/src/agent/cloud/runtime';
import { DEVIN_CLOUD_ACCOUNT, DEVIN_CLOUD_PLUGIN } from '../../../../../packages/plugins/devin/src/agent/cloud/selection';
import { PLUGIN_MANIFEST as DEVIN } from '../../../../../packages/plugins/devin/src/manifest';
import { createDroidAgentRuntime } from '../../../../../packages/plugins/droid/src/agent/runtime/factory';
import { FACTORY_CLOUD_ACCOUNT } from '../../../../../packages/plugins/droid/src/connectedAccounts/cloudIdentity';
import { PLUGIN_MANIFEST as DROID } from '../../../../../packages/plugins/droid/src/manifest';
import { createKiloAgentRuntime } from '../../../../../packages/plugins/kilo/src/agent/runtime/factory';
import { PLUGIN_MANIFEST as KILO } from '../../../../../packages/plugins/kilo/src/manifest';
import type { CloudEnd, CloudEngine, CloudVendor } from './types';

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const bytes = (value: unknown) => encoder.encode(JSON.stringify(value));
const body = (value: Uint8Array | undefined) => JSON.parse(decoder.decode(value));
function response(url: string, value: unknown, status = 200, headers: Record<string, string> = {}) {
  return { status, finalUrl: url, headers, body: bytes(value) };
}

function pluginServices(service?: { pluginId: string; localId: string }): PluginServices {
  const base = createUnavailablePluginServices();
  return { ...base, connectedAccounts: { ...base.connectedAccounts,
    async resolveSelection() { return { credentialSource: 'machineLogin' }; },
    ...(service ? {
      async getBinding(purpose: string) {
        return { purpose, service, account: { service, accountId: 'fixture' },
          target: { kind: 'account' as const, displayName: 'Fixture account' } };
      },
      async materialize() {
        return { kind: 'httpHeaders' as const, headers: { authorization: 'Bearer fixture' }, facts: { organizationId: 'fixture-org' } };
      },
    } : {}),
  } };
}

const devinId = 'devin-fixture';
// Devin REST v3. Full message replay with a null end cursor is the same-second audit recording.
function devin(): CloudVendor {
  const services = pluginServices({ pluginId: DEVIN_CLOUD_PLUGIN, localId: DEVIN_CLOUD_ACCOUNT });
  const submissions: string[] = [];
  const messages: object[] = [];
  // The recorded prompt and result can share a vendor second even as the host clock moves.
  const vendorSecond = Math.floor(Date.now() / 1000);
  let status = 'running';
  let detail: string | null = null;
  let exhaust = false;
  let repeatPriorEnd = false;
  let delayedPrompt: object | undefined;
  let stops = 0;
  const path = '/v3/organizations/fixture-org/sessions';
  const retained = path + '/' + devinId;
  let readingRefusal: 401 | 403 | 404 | null = null;
  let submitRefusal: Parameters<NonNullable<CloudVendor['refuseNextSubmit']>>[0] | null = null;
  const row = () => ({ session_id: devinId, org_id: 'fixture-org', url: 'https://app.devin.ai/s/fixture',
    status, ...(detail ? { status_detail: detail } : {}), acus_consumed: 1, pull_requests: [], updated_at: vendorSecond });
  return {
    submissions, get stops() { return stops; },
    services: { ...services, http: { ...services.http, async request(request) {
      const url = new URL(request.url);
      if (request.method === 'POST' && (url.pathname === path || url.pathname === retained + '/messages')) {
        const prompt = body(request.body).prompt ?? body(request.body).message;
        submissions.push(prompt);
        if (submitRefusal !== null) {
          const status = submitRefusal;
          submitRefusal = null;
          return response(request.url, {}, status, status === 429 ? { 'retry-after': '7' } : {});
        }
        if (exhaust) {
          exhaust = false;
          status = 'suspended';
          detail = 'user_usage_limit_exceeded';
          const { status_detail: _, ...receipt } = row();
          return response(request.url, receipt);
        }
        const waking = url.pathname === retained + '/messages' && status === 'suspended';
        const event = { event_id: `prompt-${submissions.length}`, source: 'user', origin: 'api',
          message: prompt, created_at: vendorSecond };
        if (repeatPriorEnd) {
          delayedPrompt = event;
        } else {
          status = 'running';
          detail = null;
          messages.push(event);
        }
        repeatPriorEnd = false;
        // The recorded wake receipt says claimed before status reads report running.
        return response(request.url, waking ? { ...row(), status: 'claimed' } : row());
      }
      if (request.method === 'POST' && url.pathname === retained + '/sleep') {
        stops++;
        if (readingRefusal) return response(request.url, {}, readingRefusal);
        status = 'suspended';
        detail = null;
        return response(request.url, row());
      }
      if (request.method === 'GET' && url.pathname === retained) {
        return readingRefusal ? response(request.url, {}, readingRefusal) : response(request.url, row());
      }
      if (request.method === 'GET' && url.pathname === retained + '/messages') {
        return response(request.url, { items: messages, has_next_page: false, end_cursor: null });
      }
      throw new Error(`Unexpected Devin request ${request.method} ${url.pathname}`);
    } } },
    exhaust() { exhaust = true; },
    refuseNextSubmit(status) { submitRefusal = status; },
    refuseReading(status) { readingRefusal = status; },
    repeatPriorEnd() { repeatPriorEnd = true; },
    end(outcome) {
      if (outcome === 'paused') {
        status = 'suspended';
        detail = 'inactivity';
      } else {
        status = 'running';
        detail = outcome === 'empty' ? 'finished' : 'waiting_for_user';
        if (delayedPrompt) {
          messages.push(delayedPrompt);
          delayedPrompt = undefined;
        }
        if (typeof outcome === 'object') messages.push({ event_id: `answer-${submissions.length}`, source: 'devin',
          message: outcome.text, created_at: vendorSecond });
      }
      exhaust = false;
    },
  };
}

const cursorId = 'bc-00000000-0000-0000-0000-000000000022';
// Cursor Cloud runs API and SSE. A 409 from cancel after the run ends is the audit recording.
function cursor(): CloudVendor {
  const services = pluginServices(CURSOR_CLOUD_ACCOUNT_SERVICE);
  const submissions: string[] = [];
  const reads: string[] = [];
  const runs = new Map<string, { id: string; agentId: string; status: string; result?: string }>();
  let stream = Promise.withResolvers<void>();
  let stops = 0;
  const root = '/v1/agents/' + cursorId + '/runs';
  let readingRefusal: 401 | 403 | 404 | null = null;
  const latest = () => runs.get(`run-${submissions.length}`)!;
  return {
    submissions, reads, get turnId() { return latest()?.id; }, get stops() { return stops; },
    services: { ...services, http: { ...services.http,
      async request(request) {
        const { pathname } = new URL(request.url);
        if (request.method === 'POST' && pathname === root) {
          submissions.push(body(request.body).prompt.text);
          const id = `run-${submissions.length}`;
          const run = { id, agentId: cursorId, status: 'CREATING' };
          runs.set(id, run);
          stream = Promise.withResolvers<void>();
          return response(request.url, { run });
        }
        const id = pathname.slice(root.length + 1).split('/')[0]!;
        const run = runs.get(id);
        if (run && request.method === 'GET' && pathname === root + '/' + id) {
          reads.push(id);
          return readingRefusal ? response(request.url, {}, readingRefusal) : response(request.url, run);
        }
        if (run && request.method === 'POST' && pathname.endsWith('/cancel')) {
          stops++;
          if (readingRefusal) return response(request.url, {}, readingRefusal);
          if (run.status === 'FINISHED') return response(request.url, {}, 409);
          run.status = 'CANCELLED';
          stream.resolve();
          return response(request.url, { id });
        }
        throw new Error(`Unexpected Cursor Cloud request ${request.method} ${pathname}`);
      },
      async requestStream(request, options) {
        const untilDisconnect = stream.promise;
        const signal = options?.signal;
        const onAbort = () => disconnect.resolve();
        const disconnect = Promise.withResolvers<void>();
        if (signal?.aborted) onAbort();
        else signal?.addEventListener('abort', onAbort, { once: true });
        return { status: 200, finalUrl: request.url, headers: { 'content-type': 'text/event-stream' },
          chunks: (async function* () {
            yield encoder.encode(': heartbeat\n\n');
            await Promise.race([untilDisconnect, disconnect.promise]);
          })(),
          async dispose() { signal?.removeEventListener('abort', onAbort); onAbort(); },
        };
      },
    } },
    refuseReading(status) { readingRefusal = status; },
    quiet() { stream.resolve(); },
    releaseFinishedStream() { stream.resolve(); },
    end(outcome) {
      latest().status = 'FINISHED';
      if (typeof outcome === 'object') latest().result = outcome.text;
    },
    dispose() { stream.resolve(); },
  };
}

const droidId = 'factory-session';
// Factory Execute API returns a message receipt, and the Session and message reads are independent.
function droid(): CloudVendor {
  const services = pluginServices(FACTORY_CLOUD_ACCOUNT);
  const submissions: string[] = [];
  const messages: object[] = [];
  let status = 'idle';
  let exhaust = false;
  let awaitingInput = false;
  let stops = 0;
  const session = '/api/v0/sessions/' + droidId;
  let readingRefusal: 401 | 403 | 404 | null = null;
  let submitRefusal: Parameters<NonNullable<CloudVendor['refuseNextSubmit']>>[0] | null = null;
  const computerId = 'factory-computer';
  const turnId = () => `user-${submissions.length}`;
  return {
    submissions, get turnId() { return turnId(); }, get stops() { return stops; },
    services: { ...services, http: { ...services.http, async request(request) {
      const { pathname } = new URL(request.url);
      if (request.method === 'POST' && pathname === '/api/v0/droid/execute') {
        const { prompt } = body(request.body);
        submissions.push(prompt);
        if (submitRefusal !== null) {
          const status = submitRefusal;
          submitRefusal = null;
          return response(request.url, {}, status, status === 429 ? { 'retry-after': '7' } : {});
        }
        if (exhaust) {
          exhaust = false;
          return response(request.url, { status: 402, title: 'Payment required' }, 402);
        }
        status = 'running';
        messages.push({ id: turnId(), role: 'user', createdAt: submissions.length * 10, content: [{ type: 'text', text: prompt }] });
        return response(request.url, { sessionId: droidId, computerId, messageId: turnId() }, 202);
      }
      if (request.method === 'POST' && pathname === session + '/interrupt') {
        stops++;
        if (readingRefusal) return response(request.url, {}, readingRefusal);
        status = 'idle';
        return response(request.url, { sessionId: droidId, status });
      }
      if (request.method === 'GET' && pathname === session) {
        return readingRefusal ? response(request.url, {}, readingRefusal) : response(request.url, { sessionId: droidId, computerId, status });
      }
      if (request.method === 'GET' && pathname === session + '/messages') {
        return response(request.url, { messages, pagination: { hasMore: false, nextCursor: null } });
      }
      if (request.method === 'GET' && pathname === session + '/elicitations') {
        return response(request.url, { elicitations: awaitingInput ? [{ kind: 'permission', requestId: 'factory-input' }] : [] });
      }
      throw new Error(`Unexpected Factory request ${request.method} ${pathname}`);
    } } },
    exhaust() { exhaust = true; },
    refuseNextSubmit(status) { submitRefusal = status; },
    refuseReading(status) { readingRefusal = status; },
    end(outcome) {
      awaitingInput = outcome === 'paused';
      if (awaitingInput) return;
      status = 'idle';
      const createdAt = submissions.length * 10 + 1;
      if (typeof outcome === 'object') messages.push({ id: `answer-${submissions.length}`, role: 'assistant',
        createdAt, content: [{ type: 'text', text: outcome.text }] });
      else if (outcome === 'empty') messages.push({ id: `interrupt-${submissions.length}`, role: 'user', visibility: 'llm_only',
        createdAt, content: [{ type: 'text', text: 'Request interrupted by user' }] });
    },
  };
}

function processResult(observed: PluginProcessResult['termination']['observed'], stdout = new Uint8Array(), stderr = ''): PluginProcessResult {
  return { termination: { observed, requestedBy: { kind: 'none' } }, stdout, stderr: encoder.encode(stderr),
    stdoutTruncated: false, stderrTruncated: false };
}

function child(signal: AbortSignal | undefined, initial: readonly unknown[], stopped?: () => void) {
  const finished = Promise.withResolvers<PluginProcessResult>();
  let listener: ((chunk: PluginProcessOutput) => void) | undefined;
  let sequence = 0;
  let exited = false;
  const emit = (...rows: unknown[]) => {
    for (const row of rows) listener?.({ sequence: ++sequence, stream: 'stdout', data: encoder.encode(JSON.stringify(row) + '\n') });
  };
  const exit = (code = 0, stderr = '') => {
    exited = true;
    finished.resolve(processResult({ kind: 'exit', exitCode: code }, undefined, stderr));
  };
  const terminate = () => {
    if (exited) return;
    exited = true;
    finished.resolve(processResult({ kind: 'signal', signal: 'SIGTERM' }));
  };
  signal?.addEventListener('abort', terminate, { once: true });
  void finished.promise.then(() => signal?.removeEventListener('abort', terminate));
  const handle: PluginProcessHandle = {
    async write() {}, async closeStdin() {},
    waitForExit: async () => (await finished.promise).termination,
    wait: () => finished.promise,
    onOutput(onChunk) {
      listener = onChunk;
      queueMicrotask(() => emit(...initial));
      return { dispose() { listener = undefined; } };
    },
    async interrupt() {
      if (exited) return false;
      stopped?.();
      exit();
      return true;
    },
    async dispose() { terminate(); },
  };
  return { handle, emit, exit };
}

const codexId = '5db9d20b-19f9-41b8-a786-0f42369fd81d';
// The tagged Codex cloud exec JSONL observer also reports approval waits on stderr.
function codex(): CloudVendor {
  const services = pluginServices();
  const submissions: string[] = [];
  let running: ReturnType<typeof child> | undefined;
  let stops = 0;
  return {
    submissions, get stops() { return stops; },
    services: { ...services, exec: { ...services.exec, supportsProcessInterrupt: true, readEnvironment: () => ({}),
      systemTools: { ...services.exec.systemTools, async resolve({ toolId }) {
        return { executable: { kind: 'systemTool', id: { pluginId: 'happier.agent.codex', localId: toolId } }, executablePath: '/fixture/codex' };
      } },
      async spawn(request, options) {
        const command = (request.args ?? []).join(' ');
        if (command !== 'exec --cloud --json --skip-git-repo-check --env fixture -'
          && command !== `exec --cloud --json --skip-git-repo-check resume ${codexId} -`) {
          throw new Error(`Unexpected Codex command: ${command}`);
        }
        submissions.push(decoder.decode(request.stdin));
        running = child(options?.signal, [{ type: 'thread.started', thread_id: codexId }, { type: 'turn.started' }], () => { stops++; });
        return running.handle;
      },
    } },
    end(outcome) {
      if (outcome === 'paused') {
        running!.exit(1, `Cloud thread ${codexId} is waiting for approval or user input.`);
        return;
      }
      if (typeof outcome === 'object') running!.emit({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: outcome.text } });
      running!.emit({ type: 'turn.completed' });
      running!.exit();
    },
    quiet() { running!.exit(); },
    dispose() { running?.exit(); },
  };
}

const kiloId = 'workspace_b2c0f838-68cf-4e31-b89c-38ad469e8201';
// Kilo CLI 7.8.40 reports a concrete message ID for both streamed start and retained send.
function kilo(): CloudVendor {
  const services = pluginServices();
  const submissions: string[] = [];
  const reads: string[] = [];
  const results = new Map<string, CloudEnd | undefined>();
  let readingRefusal: number | null = null;
  const messageId = () => `msg_${String(submissions.length).padStart(12, '0')}abcdefghijklmn`;
  let running: ReturnType<typeof child> | undefined;
  return {
    submissions, reads, get turnId() { return messageId(); }, stops: 0,
    services: { ...services, exec: { ...services.exec,
      systemTools: { ...services.exec.systemTools, async resolve({ toolId }) {
        return { executable: { kind: 'systemTool', id: { pluginId: 'happier.agent.kilo', localId: toolId } }, executablePath: '/fixture/kilo' };
      } },
      async spawn(request, options) {
        if (request.args?.[2] !== 'start') throw new Error('Expected Kilo Cloud start');
        submissions.push(decoder.decode(request.stdin));
        results.set(messageId(), undefined);
        running = child(options?.signal, [{ cloudAgentSessionId: kiloId, messageId: messageId(), kiloSessionId: 'local-view-id', delivery: 'queued' }]);
        return running.handle;
      },
      async run({ args = [], stdin }) {
        const command = args[2];
        if (command === 'send' && args.includes(kiloId)) {
          submissions.push(decoder.decode(stdin));
          results.set(messageId(), undefined);
          return processResult({ kind: 'exit', exitCode: 0 }, bytes({ cloudAgentSessionId: kiloId, messageId: messageId(), status: 'started' }));
        }
        const id = args.at(-1);
        if (command === 'result' && id && args.join(' ') === `--pure cloud result --session-id ${kiloId} --message-id ${id}` && results.has(id)) {
          reads.push(id);
          if (readingRefusal !== null) {
            const stderr = readingRefusal === 404
              ? 'Cloud Agent session or message was not found (HTTP 404): Message not found\n'
              : 'Error: Sign in to Kilo to use hosted sessions\n';
            return processResult({ kind: 'exit', exitCode: 1 }, undefined, stderr);
          }
          const end = results.get(id);
          return processResult({ kind: 'exit', exitCode: end ? 0 : 2 }, bytes({ cloudAgentSessionId: kiloId, messageId: id,
            status: end ? 'completed' : 'running', ...(typeof end === 'object' ? { assistant: { messageId: 'assistant-' + id, text: end.text } } : {}) }));
        }
        throw new Error(`Unexpected Kilo Cloud command ${args.join(' ')}`);
      },
    } },
    refuseReading(status) { readingRefusal = status; },
    end(outcome) {
      results.set(messageId(), outcome);
      running?.emit({ streamEventType: 'complete' });
      running?.exit();
    },
    quiet() {
      running?.emit({ streamEventType: 'error', data: { message: 'Observation interrupted √' } });
      running?.exit();
    },
    dispose() { running?.exit(); },
  };
}

export const cloudEngines: readonly CloudEngine[] = [
  { agentId: 'devin', manifest: DEVIN, factory: createDevinCloudRuntime, retainedId: devinId,
    environment: { savedEnvironmentId: 'fixture-org/fixture/repo' }, createVendor: devin,
    pause: { failure: 'devin_session_paused' }, emptyOutcome: { statusMessageId: /^devin-result:/ },
    unsupported: { quiet: 'Devin REST v3 reads status and messages by HTTP and has no turn stream' } },
  { agentId: 'cursor', manifest: CURSOR, factory: createCursorAgentRuntime, retainedId: cursorId,
    environment: { savedEnvironmentId: 'fixture' }, createVendor: cursor, lateStopRace: true,
    unsupported: { paused: 'Cursor runs expose no paused state', credit: 'the recorded Cursor run contract has no credit-specific response' } },
  { agentId: 'droid', manifest: DROID, factory: createDroidAgentRuntime, retainedId: droidId,
    environment: { savedEnvironmentId: 'environment:fixture' }, createVendor: droid, freshSession: 'readRefusal',
    pause: { notice: 'Factory is waiting for input.' }, creditRefusal: 'provider_usage_limit',
    emptyOutcome: { failure: 'factory_cloud_turn_without_answer' },
    unsupported: { quiet: 'Factory Execute and Session reads use request/response HTTP' } },
  { agentId: 'codex', manifest: CODEX, factory: createCodexAgentRuntime, retainedId: codexId,
    environment: { savedEnvironmentId: 'fixture' }, createVendor: codex,
    freshSession: true, pause: { failure: 'approval_context_unavailable' }, quietFailure: 'codex_cloud_observation_lost',
    stopFailure: 'outcome_unknown',
    unsupported: { credit: 'cloud exec JSONL has no recorded structured credit response',
      restartRunning: 'cloud exec can send to a retained thread but exposes no read for an accepted in-flight turn',
      restartEnded: 'the stand-in has no continuation check (see controls.continuation.test.ts)' } },
  { agentId: 'kilo', manifest: KILO, factory: createKiloAgentRuntime, retainedId: kiloId,
    environment: { repository: { repo: 'fixture/repo', branch: 'main' } }, createVendor: kilo, freshSession: 'quiet',
    unsupported: { paused: 'Kilo cloud result exposes queued, running, completed and failed, with no paused state',
      credit: 'the pinned cloud CLI has no recorded credit-specific result',
      stop: 'the pinned cloud CLI has no cloud cancel command', lateStop: 'the pinned cloud CLI has no cloud cancel command' } },
];
