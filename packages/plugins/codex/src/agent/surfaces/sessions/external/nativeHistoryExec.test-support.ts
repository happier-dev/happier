import { vi } from 'vitest';

import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ExecService, PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import type { PluginJsonRpcClient, PluginProtocolClientHandle } from '@happier-dev/plugin-sdk/exec/protocol-clients';

import { admitTestExecSpawn } from '../../../runtime/appServer/client.test-support.js';

function processResult(stdout: string): PluginProcessResult {
  return {
    termination: {
      observed: { kind: 'exit', exitCode: 0 },
      requestedBy: { kind: 'none' },
    },
    stdout: new TextEncoder().encode(stdout),
    stderr: new Uint8Array(),
    stdoutTruncated: false,
    stderrTruncated: false,
  };
}

/** What a test hands over, as the vendor process sends it. */
function overTheWire(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}

export type NativeImportWire = Readonly<{
  environment: (keys: readonly string[]) => Readonly<Record<string, string>>;
  request(method: string, value: unknown, emit: (method: string, params: unknown) => void): Promise<unknown>;
}>;

/** Stands in for the vendor process: answers its history requests with its own paging rules. */
export function createThreadListingExec(
  requests: string[],
  threads: readonly Readonly<{
    id: string;
    name: string;
    createdAt: number;
    updatedAt: number;
    cwd: string;
  }>[] = [{
    id: '33333333-3333-3333-3333-333333333333',
    name: 'Native app-server thread',
    createdAt: 1_768_000_000,
    updatedAt: 1_768_000_100,
    cwd: '/repo/native',
  }],
  nativeHistory?: { items: Record<string, unknown>[]; onLaunch?: (spec: unknown) => void; onDispose?: () => Promise<void>; readFailure?: Error; onThreadRead?: (threadId: string, includeTurns: unknown) => void | Promise<void>; threadReadFailure?: Error; threadReadResult?: unknown },
  nativeImport?: NativeImportWire,
): ExecService {
  let onReceived: Parameters<PluginJsonRpcClient['onNotificationReceived']>[0] | undefined;
  const never = new Promise<PluginProcessResult>(() => undefined);
  const client: PluginJsonRpcClient = {
    async request(method, value) {
      requests.push(method);
      if (nativeImport && method.startsWith('externalAgentConfig/')) {
        return overTheWire(await nativeImport.request(method, value, (event, params) =>
          onReceived?.({ method: event, params: overTheWire(params), receivedAtMs: Date.now() })));
      }
      if (method === 'thread/items/list' && nativeHistory) {
        if (nativeHistory.readFailure) throw nativeHistory.readFailure;
        const args = value as { sortDirection: string; limit: number; cursor?: string };
        const anchor = args.cursor ? JSON.parse(args.cursor) as { index: number; inclusive: boolean } : null;
        const desc = args.sortDirection === 'desc';
        const all = nativeHistory.items.map((entry, index) => ({ entry, index })).filter(({ index }) => !anchor || (desc
          ? (anchor.inclusive ? index <= anchor.index : index < anchor.index)
          : (anchor.inclusive ? index >= anchor.index : index > anchor.index)));
        if (desc) all.reverse();
        const page = all.slice(0, args.limit);
        return { data: overTheWire(page.map(row => row.entry)), nextCursor: all.length > page.length
          ? JSON.stringify({ index: page.at(-1)!.index, inclusive: false }) : null,
          backwardsCursor: page.length ? JSON.stringify({ index: page[0]!.index, inclusive: true }) : null };
      }
      if (method === 'thread/read') {
        const input = value as { threadId: string; includeTurns?: boolean };
        await nativeHistory?.onThreadRead?.(input.threadId, input.includeTurns);
        if (nativeHistory?.threadReadFailure) throw nativeHistory.threadReadFailure;
        return overTheWire(nativeHistory?.threadReadResult ?? { thread: threads.find((thread) => thread.id === input.threadId) ?? { id: input.threadId } });
      }
      if (method === 'thread/list') {
        return { data: overTheWire(threads) };
      }
      return {};
    },
    async notify() {},
    onNotification: () => ({ dispose: () => undefined }),
    onNotificationReceived(receive) {
      onReceived = receive;
      return { dispose() { if (onReceived === receive) onReceived = undefined; } };
    },
    onRequest: () => ({ dispose: () => undefined }),
    dispose: async () => undefined,
  };
  const handle: PluginProtocolClientHandle<'jsonRpc'> = {
    client,
    process: {
      write: async () => undefined,
      closeStdin: async () => undefined,
      async waitForExit() { return (await this.wait()).termination; },
      wait: () => never,
      onOutput: () => ({ dispose: () => undefined }),
      dispose: async () => undefined,
    },
    wait: () => never,
    dispose: async () => { await nativeHistory?.onDispose?.(); },
  };
  return {
    ...(nativeImport ? { readEnvironment: nativeImport.environment } : {}),
    agentCli: { checkReadiness: async () => ({ launchable: [] }) },
    systemTools: {
      resolve: async () => ({
        executable: { kind: 'systemTool', id: 'codex-cli' },
        executablePath: '/fixture/codex',
      }),
    },
    run: vi.fn(async (request: Parameters<ExecService['run']>[0]) => (
      request.args?.[0] === '--version'
        ? processResult('codex-cli 0.145.0\n')
        : processResult('realtime_conversation                under development  false\n')
    )),
    spawn: vi.fn(async () => {
      throw new Error('The native app-server path must use exec.clients.spawn');
    }),
    withSpawnAdmission: admitTestExecSpawn,
    clients: {
      spawn: async (spec: unknown) => { nativeHistory?.onLaunch?.(spec); return handle; },
    },
  } as unknown as ExecService;
}
