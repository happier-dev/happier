import { randomUUID } from 'node:crypto';
import { posix } from 'node:path';
import { RequestError, type CreateTerminalRequest, type TerminalExitStatus } from '@agentclientprotocol/sdk/unstable';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { WORKSPACE_FILE_RPC_MAX_RESPONSE_UTF8_BYTES } from '@happier-dev/protocol/machines/workspaceFiles';

import { bindToHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { confineWorkspaceTargetPath } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemPathAuthorization';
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
  let output = '';
  let truncated = false;
  let outcome: TerminalOutcome | undefined;
  const append = (chunk: string) => {
    const bytes = Buffer.from(output + chunk);
    let start = Math.max(0, bytes.length - outputLimit);
    if (start > 0) truncated = true;
    // Drop any partial UTF-8 character at the start of the retained bytes.
    while ((bytes[start] & 0xc0) === 0x80) start += 1;
    output = bytes.toString('utf8', start);
  };
  child.stdout.setEncoding('utf8').on('data', append);
  child.stderr.setEncoding('utf8').on('data', append);
  const completion = new Promise<TerminalOutcome>((resolve) => {
    const settle = (result: TerminalOutcome) => {
      if (outcome) return;
      outcome = result;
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
      return { output, truncated, ...(outcome ? { exitStatus: outcome.status } : {}) };
    },
    async waitForExit() {
      const result = await completion;
      if (result.kind === 'failed') throw result.error;
      return result.status;
    },
    async kill() {
      if (!outcome) await child.terminateTree();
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
      if (permission.decision !== 'approved') throw new RequestError(403, 'ACP terminal execution was not approved');
      signal.throwIfAborted();
      authority?.assertCurrent();

      const limit = Math.min(requestedLimit, TERMINAL_OUTPUT_BYTES);
      // The holder filters its environment overlay. Keep values out of the approval record.
      const env = Object.fromEntries((request.env ?? []).map(({ name, value }) => [name, value]));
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
