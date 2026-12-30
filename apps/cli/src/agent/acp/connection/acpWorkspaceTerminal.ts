import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { RequestError, type CreateTerminalRequest, type TerminalExitStatus } from '@agentclientprotocol/sdk/unstable';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/machines/workspaceFiles';

import { bindToHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { confineWorkspaceTargetPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
import { isWorkspaceDisplayEnvKey } from '@/workspaces/source/holderWorkspaceCommand';
import type { WorkspaceChildProcess, WorkspaceSource } from '@/workspaces/source/workspaceSource';
import type { AcpPermissionHandler } from '../permissions/acpPermissionHandler';
import type { AcpClientTerminalHandlers } from './types';

// Keep one managed workspace output within the shared reply budget, even with JSON escaping.
const TERMINAL_OUTPUT_ENVELOPE = { output: '', truncated: false, exitStatus: { exitCode: -2147483648, signal: 'SIGTERM' } };
const TERMINAL_OUTPUT_BYTES = Math.floor(
  (WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES - Buffer.byteLength(JSON.stringify(TERMINAL_OUTPUT_ENVELOPE))) / 6,
);

type TerminalOutcome =
  | Readonly<{ kind: 'exited'; status: TerminalExitStatus }>
  | Readonly<{ kind: 'failed'; error: RequestError }>;

function terminalFailure(error: unknown): RequestError {
  if (error instanceof RequestError) return error;
  return RequestError.internalError({ code: readRpcErrorCode(error) }, error instanceof Error ? error.message : String(error));
}

function trackTerminal(sessionId: string, child: WorkspaceChildProcess, outputLimit: number) {
  let chunks: Buffer[] = [];
  let headIndex = 0;
  let bufferedBytes = 0;
  let cachedOutput: string | null = '';
  let truncated = false;
  let outcome: TerminalOutcome | undefined;
  let activeChild: WorkspaceChildProcess | undefined = child;

  const decodeBufferedOutput = (): string => {
    if (cachedOutput !== null) return cachedOutput;
    if (bufferedBytes === 0) {
      cachedOutput = '';
      return cachedOutput;
    }
    const activeCount = chunks.length - headIndex;
    const bytes = activeCount === 1
      ? chunks[headIndex]!
      : Buffer.concat(headIndex === 0 ? chunks : chunks.slice(headIndex), bufferedBytes);
    let start = 0;
    // Drop any partial UTF-8 character at the start of the retained bytes.
    while (start < bytes.length && (bytes[start]! & 0xc0) === 0x80) start += 1;
    cachedOutput = bytes.toString('utf8', start);
    if (outcome) {
      chunks = [];
      headIndex = 0;
      bufferedBytes = 0;
    }
    return cachedOutput;
  };

  const append = (chunk: string | Buffer) => {
    const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk;
    if (buf.length === 0) return;
    if (outputLimit === 0) {
      truncated = true;
      cachedOutput = '';
      return;
    }
    cachedOutput = null;
    if (buf.length >= outputLimit) {
      if (bufferedBytes > 0 || buf.length > outputLimit) truncated = true;
      // Copy only the retained tail when buf exceeds outputLimit so the oversized chunk can be collected.
      const tail = buf.length > outputLimit
        ? Buffer.from(buf.subarray(buf.length - outputLimit))
        : buf;
      chunks = [tail];
      headIndex = 0;
      bufferedBytes = tail.length;
      return;
    }
    chunks.push(buf);
    bufferedBytes += buf.length;
    while (bufferedBytes > outputLimit) {
      truncated = true;
      const excess = bufferedBytes - outputLimit;
      const head = chunks[headIndex]!;
      if (head.length <= excess) {
        bufferedBytes -= head.length;
        headIndex += 1;
      } else {
        chunks[headIndex] = head.subarray(excess);
        bufferedBytes -= excess;
      }
    }
    if (headIndex > 0 && (headIndex * 2 >= chunks.length || headIndex >= 64)) {
      chunks = chunks.slice(headIndex);
      headIndex = 0;
    }
  };

  const stdout = child.stdout.setEncoding('utf8');
  const stderr = child.stderr.setEncoding('utf8');
  stdout.on('data', append);
  stderr.on('data', append);
  const completion = new Promise<TerminalOutcome>((resolve) => {
    const settle = (result: TerminalOutcome) => {
      if (outcome) return;
      outcome = result;
      stdout.off('data', append);
      stderr.off('data', append);
      activeChild = undefined;
      if (result.kind === 'exited') {
        decodeBufferedOutput();
      } else {
        chunks = [];
        headIndex = 0;
        bufferedBytes = 0;
      }
      resolve(result);
    };
    const fail = (error: Error) => settle({ kind: 'failed', error: terminalFailure(error) });
    child.once('error', fail);
    child.once('close', (exitCode, signal) => settle({ kind: 'exited', status: { exitCode, signal } }));
  });
  // ACP has no terminal input method. A process may close stdin before our EOF.
  child.stdin.on('error', () => undefined);
  child.stdin.end();
  return {
    sessionId,
    output() {
      if (outcome?.kind === 'failed') throw outcome.error;
      return { output: decodeBufferedOutput(), truncated, ...(outcome ? { exitStatus: outcome.status } : {}) };
    },
    async waitForExit() {
      const result = await completion;
      if (result.kind === 'failed') throw result.error;
      return result.status;
    },
    async kill() {
      if (!outcome && activeChild) await activeChild.terminateTree();
    },
  };
}

/** One connection owns the terminal IDs and admits execution through the Session permission owner. */
export function createAcpWorkspaceTerminal(input: Readonly<{
  source: WorkspaceSource;
  rootPath: string;
  permissionHandler: AcpPermissionHandler;
  beforeRequest(sessionId: string): Promise<void | Readonly<{ assertCurrent(): void; requireExplicitApproval?: true }>>;
  onCleanupFailure(error: unknown): void;
}>) {
  const terminals = new Map<string, ReturnType<typeof trackTerminal>>();
  let creation = new AbortController();
  let closed = false;
  const get = ({ sessionId, terminalId }: { sessionId: string; terminalId: string }) => {
    const terminal = terminals.get(terminalId);
    if (!terminal || terminal.sessionId !== sessionId) throw RequestError.resourceNotFound(terminalId);
    return terminal;
  };
  const handlers: AcpClientTerminalHandlers = {
    create: bindToHostedSessionScope(async (request: CreateTerminalRequest, requestSignal: AbortSignal) => {
      if (closed) throw RequestError.invalidRequest();
      const signal = AbortSignal.any([creation.signal, requestSignal]);
      const authority = await input.beforeRequest(request.sessionId);
      const cwd = request.cwd ?? input.rootPath;
      const requestedLimit = request.outputByteLimit ?? TERMINAL_OUTPUT_BYTES;
      if (!posix.isAbsolute(cwd)) throw RequestError.invalidParams({ cwd }, 'ACP terminal cwd must be absolute');
      if (!Number.isSafeInteger(requestedLimit) || requestedLimit < 0) {
        throw RequestError.invalidParams({}, 'ACP terminal output limit must be a nonnegative integer');
      }
      const resolved = await confineWorkspaceTargetPath({
        targetPath: cwd, rootPath: input.rootPath, facts: input.source, platform: 'linux',
      });
      if (!resolved.valid) throw RequestError.invalidParams({ code: resolved.errorCode }, resolved.error);
      signal.throwIfAborted();
      authority?.assertCurrent();

      const terminalId = randomUUID();
      const command = { command: request.command, args: request.args ?? [], cwd: resolved.resolvedPath };
      const permission = await input.permissionHandler.handleToolCall(terminalId, 'Bash', command, {
        origin: 'host_acp_terminal', requireExplicitApproval: authority?.requireExplicitApproval ?? 'provider', signal,
      });
      if (permission.decision !== 'approved') {
        const reasonCode = permission.reasonCode ?? 'permission_denied';
        throw new RequestError(403, `ACP terminal execution was not approved: ${reasonCode}`, { reasonCode });
      }
      signal.throwIfAborted();
      authority?.assertCurrent();

      const limit = Math.min(requestedLimit, TERMINAL_OUTPUT_BYTES);
      const env = Object.fromEntries((request.env ?? [])
        .filter(({ name }) => isWorkspaceDisplayEnvKey(name))
        .map(({ name, value }) => [name, value]));
      try {
        terminals.set(terminalId, trackTerminal(request.sessionId, input.source.spawn({ ...command, env }), limit));
      } catch (error) {
        throw terminalFailure(error);
      }
      return { terminalId };
    }),
    output: (request) => get(request).output(),
    waitForExit: (request) => get(request).waitForExit(),
    kill: async (request) => { await get(request).kill(); return {}; },
    release: async (request) => {
      await get(request).kill();
      terminals.delete(request.terminalId);
      return {};
    },
  };

  const stopTerminals = async () => {
    creation.abort();
    const results = await Promise.allSettled([...terminals.values()].map(terminal => terminal.kill()));
    for (const result of results) {
      if (result.status === 'rejected') input.onCleanupFailure(terminalFailure(result.reason));
    }
  };
  return {
    handlers,
    async stopWhile(cancel: () => Promise<void>) {
      const previous = creation;
      const stopping = stopTerminals();
      try { await cancel(); }
      finally {
        await stopping;
        if (creation === previous && !closed) creation = new AbortController();
      }
    },
    async dispose() {
      closed = true;
      await stopTerminals();
      terminals.clear();
    },
  };
}
