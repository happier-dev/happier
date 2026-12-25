import { createServer } from 'node:http';
import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { ensureSessionMachineAccessKeyBinding } from './ensureSessionMachineAccessKeyBinding';
import { readHttpStatus } from '@/api/client/httpStatusError';
import { classifyPrimarySessionRuntimeIssue } from '@/agent/runtime/session/errors/classifyPrimarySessionRuntimeIssue';
import { SessionRuntimeIssueV1Schema } from '@happier-dev/protocol/sessions/control/runtimeIssueV1';
import { reportSessionRunnerFailure } from '@/cli/resolveSessionRunnerFailureExitCode';
import { logger } from '@/ui/logger';
import { ConnectedServiceCredentialHttpClient } from '@/api/client/connectedServiceCredentialApi';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { runInHostedSessionScope } from '@/agent/runtime/lifecycle/hostedSessionScope';

describe('access-key bootstrap Home failure seam', () => {
  afterEach(() => vi.restoreAllMocks());

  it('retains each concurrent Session timeout while reusing an established machine binding', async () => {
    let releaseResponse!: () => void;
    const responseGate = new Promise<void>((resolve) => { releaseResponse = resolve; });
    const responsePromise = responseGate.then(() => ({ status: 200, data: { accessKey: { data: 'existing' } } }));
    // Axios is the network boundary; exercise the actual binding caches and request policy.
    const getSpy = vi.spyOn(axios, 'get').mockReturnValue(responsePromise as ReturnType<typeof axios.get>);
    const bindWithTimeout = (timeout: string) => runInHostedSessionScope({
      environment: { NODE_ENV: 'test', HAPPIER_SESSION_CONTROL_HTTP_TIMEOUT_MS: timeout },
    }, () => ensureSessionMachineAccessKeyBinding({ serverUrl: 'http://binding-policy.example.test',
      token: 'token', sessionId: 'shared-target-session', machineId: 'shared-machine' }));
    const bindings = [bindWithTimeout('1100'), bindWithTimeout('2200'), bindWithTimeout('1100')];
    try {
      await vi.waitFor(() => expect(getSpy.mock.calls.map(([, options]) => options?.timeout)).toEqual([1100, 2200]));
    } finally {
      releaseResponse();
    }
    await expect(Promise.all(bindings)).resolves.toEqual([undefined, undefined, undefined]);
    await bindWithTimeout('3300');
    expect(getSpy).toHaveBeenCalledTimes(2);
  });

  it('classifies a lost committed binding receipt without fatal reporting and rejoins its exact tuple', async () => {
    let bound = false;
    let writes = 0;
    const requests: string[] = [];
    const server = createServer((request, response) => {
      request.resume();
      requests.push(`${request.method} ${request.url}`);
      if (request.method === 'POST') {
        bound = true;
        writes += 1;
        request.socket.destroy();
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ accessKey: bound ? { data: 'incumbent-binding' } : null }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected test Home listener');
    const origin = `http://127.0.0.1:${address.port}`;
    const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    try {
      await runWithServerHttpBaseUrl(origin, async () => {
        const input = { token: 'PRIVATE_TOKEN', sessionId: 'receipt-session', machineId: 'receipt-machine' };
        const failure: unknown = await ensureSessionMachineAccessKeyBinding(input).catch((error: unknown) => error);
        expect(failure).toMatchObject({ code: 'ECONNRESET' });
        expect(SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: failure })))
          .toMatchObject({ code: 'preparation_pending', source: 'dependency_failure' });
        expect(reportSessionRunnerFailure(failure)).toBe(1);
        expect(fatal).not.toHaveBeenCalled();
        await ensureSessionMachineAccessKeyBinding(input);
        expect(writes).toBe(1);
        expect(requests).toEqual([
          'GET /v1/access-keys/receipt-session/receipt-machine',
          'POST /v1/access-keys/receipt-session/receipt-machine',
          'GET /v1/access-keys/receipt-session/receipt-machine',
        ]);
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('retains Account-mode preflight HTTP 500 for machine bootstrap without caching unknown as a key failure', async () => {
    let unavailable = true;
    const server = createServer((request, response) => {
      request.resume();
      response.writeHead(unavailable ? 500 : 200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(unavailable ? { error: 'PRIVATE_RESPONSE' } : { mode: 'plain', updatedAt: 1 }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected test Home listener');
    try {
      await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, async () => {
        const api = new ConnectedServiceCredentialHttpClient({ token: 'PRIVATE_TOKEN' });
        await expect(api.getAccountEncryptionMode()).resolves.toBe('unknown');
        const failure: unknown = await api.getAccountEncryptionMode({ throwOnTransportError: true })
          .catch((error: unknown) => error);
        expect(readHttpStatus(failure)).toBe(500);
        expect(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: failure }))
          .toMatchObject({ code: 'preparation_pending', source: 'dependency_failure' });
        unavailable = false;
        await expect(api.getAccountEncryptionMode({ throwOnTransportError: true })).resolves.toBe('plain');
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it.each(['GET', 'POST'] as const)('preserves a %s HTTP 500 for supervised preparation recovery and rejoins the same binding', async failingMethod => {
    let unavailable = true;
    let bound = false;
    const requests: string[] = [];
    const server = createServer((request, response) => {
      request.resume();
      requests.push(`${request.method} ${request.url}`);
      const fail = unavailable && request.method === failingMethod;
      response.writeHead(fail ? 500 : 200, { 'content-type': 'application/json' });
      if (!fail && request.method === 'POST') bound = true;
      response.end(JSON.stringify(fail ? { error: 'PRIVATE_RESPONSE' }
        : request.method === 'GET' ? { accessKey: bound ? { id: 'existing' } : null } : { success: true }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected test Home listener');
    const input = { serverUrl: `http://127.0.0.1:${address.port}`, token: 'PRIVATE_TOKEN',
      sessionId: `session-${failingMethod}`, machineId: 'machine-bootstrap' };
    const fatal = vi.spyOn(logger, 'fatal').mockImplementation(() => {});
    try {
      const failure: unknown = await ensureSessionMachineAccessKeyBinding(input).catch((error: unknown) => error);
      expect(readHttpStatus(failure)).toBe(500);
      const issue = SessionRuntimeIssueV1Schema.parse(classifyPrimarySessionRuntimeIssue({ cause: 'session_error', error: failure }));
      expect(issue).toMatchObject({ code: 'preparation_pending', source: 'dependency_failure' });
      expect(JSON.stringify(issue)).not.toMatch(/PRIVATE|127\.0\.0\.1/);
      expect(reportSessionRunnerFailure(failure)).toBe(1);
      expect(fatal).not.toHaveBeenCalled();
      unavailable = false;
      await ensureSessionMachineAccessKeyBinding(input);
      expect(bound).toBe(true);
      expect(new Set(requests.map(request => request.split(' ')[1]))).toEqual(new Set([
        `/v1/access-keys/${input.sessionId}/${input.machineId}`,
      ]));
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it.each([false, true])('refuses before contacting Home when the requester has no authorization (fresh Session: %s)', async sessionCreatedByCaller => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      request.resume();
      requests.push(`${request.method} ${request.headers.authorization ?? 'unsigned'}`);
      response.writeHead(401, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'Missing authorization header' }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected test Home listener');
    try {
      const failure: unknown = await ensureSessionMachineAccessKeyBinding({
        serverUrl: `http://127.0.0.1:${address.port}`, token: 'INSTALLED_TOKEN', sessionId: 'requester-session',
        machineId: 'requester-machine', sessionCreatedByCaller, authorizeRequest: () => null,
      }).catch((error: unknown) => error);
      expect(parseActionExecuteFailure(failure)).toMatchObject({ effectAttempted: false,
        details: { authorizationRefusalReason: 'authorization_headers_missing' } });
      expect(requests).toEqual([]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });

  it('binds a Session its caller just created with one write and no lookup round trip', async () => {
    const requests: string[] = [];
    const server = createServer((request, response) => {
      request.resume();
      requests.push(`${request.method} ${request.url}`);
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify(request.method === 'POST' ? { success: true } : { accessKey: null }));
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected test Home listener');
    try {
      await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, async () => {
        await ensureSessionMachineAccessKeyBinding({ token: 'PRIVATE_TOKEN', sessionId: 'fresh-session',
          machineId: 'fresh-machine', sessionCreatedByCaller: true });
        expect(requests).toEqual(['POST /v1/access-keys/fresh-session/fresh-machine']);
      });
    } finally {
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  });
});
