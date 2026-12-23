import { projectExternalActionMachineRuntimeDemandV1 } from '@happier-dev/protocol/actions/actionSpecs';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { wrapApiTokenEncryptionAccessV1 } from '@happier-dev/protocol';
import { formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_ENCRYPTED_CONTENT_REFUSAL } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { ExternalActionRequestEnvelopeV2Schema, openExternalActionRequestV2, prepareExternalActionResponseV2 } from '@happier-dev/protocol/actions';
import { ExternalActionMachineBootstrapListV1Schema } from '@happier-dev/protocol/actions/externalActionApi';

import { withCliApiToken } from '@/auth/cliApiToken';
import { reloadConfiguration } from '@/configuration';
import { readStoredCredentials } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createCliActionExecutorFromCredentials } from './createCliActionExecutorFromCredentials';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';

const persistentMachineBootstrap = ExternalActionMachineBootstrapListV1Schema.parse([
  { id: 'machine-1', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null },
]);
const legacyE2eeCurrentness = { mode: 'e2ee', version: 1, updatedAt: 1, accountScopedWriteV2At: null,
  signingKeyFingerprint: null, contentKeyFingerprint: null };

describe('CLI encrypted SDK transport through real HTTP', () => {
  it.each([
    { refusal: 'a limited token that it cannot read encrypted content', errorCode: 're_link_required',
      error: API_TOKEN_ENCRYPTED_CONTENT_REFUSAL, machines: persistentMachineBootstrap },
    { refusal: 'a token holding keys to be replaced when the Home reports its own Machine as Plain',
      errorCode: 'account_mode_downgrade_unverified', error: expect.stringContaining('create a new API token'),
      machines: [{ id: 'machine-1', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null,
        installationId: 'installation-1', dataEncryptionKey: null, access: { custodian: { accountId: 'account-1', displayName: 'Owner' },
          role: 'use', resourceMode: 'plain', accessState: 'ready' } }] },
  ])('tells $refusal', async ({ errorCode, error, machines }) => {
    const contentPrivateKey = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    const context = { serverIdentityId: 'srv_sdk', accountId: 'account-1', tokenId: '123e4567-e89b-42d3-a456-426614174000',
      contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=' };
    const wrappingSecret = new Uint8Array(32).fill(7);
    const token = formatAccountApiTokenCredentialV1({ serverIdentityId: context.serverIdentityId, accountId: context.accountId,
      contentPublicKey: context.contentPublicKey, wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      bearer: `hap_v1_${context.tokenId}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}` });
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret, contentPrivateKey,
      randomBytes: (length) => new Uint8Array(length).fill(3) });
    const actionCalls: string[] = [];
    // Home refuses a limited token's currentness read; the credential and SDK stay real.
    const server = createServer((request, response) => {
      const path = new URL(request.url!, 'http://home').pathname;
      if (path.startsWith('/v1/actions/')) actionCalls.push(path);
      const [status, body] = path === '/v1/account/encryption/currentness' ? [403, { error: 'present_user_required' }]
        : path.endsWith('/encryption-access') ? [200, { v: 1, accountId: context.accountId, tokenId: context.tokenId, encryptionAccess }]
          : path === '/v1/machines' ? [200, machines] : [404, { error: 'not_found' }];
      response.writeHead(status as number, { 'content-type': 'application/json' });
      response.end(JSON.stringify(body));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const endpoint = `http://127.0.0.1:${address.port}`;
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN']);
    try {
      await withTempDir('happier-cli-limited-token-', async (homeDir) => {
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: endpoint, HAPPIER_WEBAPP_URL: endpoint, HAPPIER_TOKEN: undefined });
        reloadConfiguration();
        await withCliApiToken(token, async () => {
          const credentials = await readStoredCredentials();
          if (!credentials) throw new Error('Expected invocation credential');
          const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'cloud', serverApiUrl: endpoint, machineId: 'machine-1' });
          await expect(executor.execute('session.message.send', { sessionId: 'c123456789012345678901234', message: 'hello' }, { surface: 'cli' }))
            .resolves.toMatchObject({ ok: false, errorCode, error });
          expect(actionCalls).toEqual([]);
        });
      });
    } finally {
      env.restore(); reloadConfiguration();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
  it.each([false, true])('keeps local credential custody and protects the complete Action (direct daemon: %s)', async (directDaemon) => {
    const material = { type: 'dataKey' as const, machineKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1) };
    const context = { serverIdentityId: 'srv_sdk', accountId: 'account-1', tokenId: '123e4567-e89b-42d3-a456-426614174000',
      contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=' };
    const wrappingSecret = new Uint8Array(32).fill(7);
    const bearer = `hap_v1_${context.tokenId}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
    const token = formatAccountApiTokenCredentialV1({ bearer, wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      serverIdentityId: context.serverIdentityId, accountId: context.accountId, contentPublicKey: context.contentPublicKey });
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret, contentPrivateKey: material.machineKey,
      randomBytes: (length) => new Uint8Array(length).fill(3) });
    const captured: unknown[] = [];
    const failures: unknown[] = [];
    const server = createServer((request, response) => {
      void (async () => {
        let body = '';
        for await (const chunk of request) body += String(chunk);
        captured.push({ path: request.url, authorization: request.headers.authorization, body });
        expect(request.headers.authorization).toBe(`Bearer ${bearer}`);
        let result: unknown;
        if (request.url === '/v1/account/encryption/currentness') {
          result = legacyE2eeCurrentness;
        } else if (request.url?.endsWith('/encryption-access')) {
          expect(body).toBe('{}');
          result = { v: 1, accountId: context.accountId, tokenId: context.tokenId, encryptionAccess };
        } else if (request.url?.endsWith('/v1/machines')) {
          // A protected Action aimed at a Machine first asks the bootstrap
          // projection what that Machine publishes, so a restricted Runner is
          // sealed with its own content key. This Home hosts one ordinary
          // persistent daemon, so the released Account sealing stands.
          result = persistentMachineBootstrap;
        } else {
          const envelope = ExternalActionRequestEnvelopeV2Schema.parse(JSON.parse(body));
          expect(envelope.target).toEqual({ kind: 'machine', machineId: 'machine-1' });
          const actionId = decodeURIComponent(request.url!.split('/').at(-1)!);
          const binding = { serverIdentityId: context.serverIdentityId, accountId: context.accountId,
            credentialId: context.tokenId, actionId,
            requestId: envelope.requestId, target: envelope.target! };
          const input = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding, material })?.input;
          const executionResult = actionId === 'session.list'
            ? { sessions: [{ id: 'c123456789012345678901234', tag: 'private-tag-sentinel', createdAt: 1, updatedAt: 2,
              active: true, activeAt: 2, share: null, encryption: null }], nextCursor: null, hasNext: false }
            // A real `session.message.send` admission result: the SDK settles
            // every success through the Action's declared output schema, so the
            // private sentinel has to travel inside a result the Action can
            // actually return.
            : { status: 'accepted', localId: 'private-result-sentinel' };
          expect(input).toMatchObject(actionId === 'session.list'
            ? { limit: 200 }
            : { sessionId: 'c123456789012345678901234', message: 'private-input-sentinel' });
          result = prepareExternalActionResponseV2({ request: envelope, binding, material, executedMachineId: 'machine-1',
            randomBytes: (length) => new Uint8Array(length).fill(4), execution: { ok: true, result: executionResult } }).response;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(result));
      })().catch((error: unknown) => { failures.push(error); response.writeHead(500); response.end('{}'); });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const endpoint = `http://127.0.0.1:${address.port}`;
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN']);
    try {
      await withTempDir('happier-cli-encrypted-sdk-', async (homeDir) => {
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: endpoint, HAPPIER_WEBAPP_URL: endpoint, HAPPIER_TOKEN: undefined });
        reloadConfiguration();
        if (directDaemon) {
          await mkdir(join(homeDir, 'servers', 'cloud'), { recursive: true });
          await writeFile(join(homeDir, 'servers', 'cloud', 'daemon.state.json'), JSON.stringify({ pid: process.pid,
            httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'test', machineId: 'machine-1' }));
        }
        await withCliApiToken(token, async () => {
          const credentials = await readStoredCredentials();
          expect(credentials?.token).toBe(bearer);
          if (!credentials) throw new Error('Expected invocation credential');
          const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'cloud', serverApiUrl: endpoint, machineId: 'machine-1' });
          await expect(executor.execute('session.message.send', {
            sessionId: directDaemon ? 'private-tag-sentinel' : 'c123456789012345678901234', message: 'private-input-sentinel',
          }, { surface: 'cli' })
            .catch((error: unknown) => { if (failures.length) throw new AggregateError(failures, 'HTTP fixture failed'); throw error; }))
            .resolves.toEqual({ ok: true, result: { status: 'accepted', localId: 'private-result-sentinel' } });
        });
        expect(failures).toEqual([]);
        expect(JSON.stringify(captured)).not.toContain('sentinel');
        expect(JSON.stringify(captured)).not.toContain(token);
      });
    } finally {
      env.restore(); reloadConfiguration();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it.each([false, true])('carries the token requester and authored child target over MCP (direct daemon: %s)', async (directDaemon) => {
    // SQ6: a token MCP caller's contributed Action must reach its Machine as the
    // token's requester with content custody, never as the installed daemon's Account.
    const material = { type: 'dataKey' as const, machineKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1) };
    const context = { serverIdentityId: 'srv_sdk', accountId: 'account-1', tokenId: '123e4567-e89b-42d3-a456-426614174000',
      contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=' };
    const wrappingSecret = new Uint8Array(32).fill(7);
    const bearer = `hap_v1_${context.tokenId}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
    const token = formatAccountApiTokenCredentialV1({ bearer, wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      serverIdentityId: context.serverIdentityId, accountId: context.accountId, contentPublicKey: context.contentPublicKey });
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret, contentPrivateKey: material.machineKey,
      randomBytes: (length) => new Uint8Array(length).fill(3) });
    const invoked: unknown[] = [];
    const failures: unknown[] = [];
    const childSessionId = 'c123456789012345678901234';
    const requests: string[] = [];
    const server = createServer((request, response) => {
      void (async () => {
        requests.push(request.url ?? '');
        let body = '';
        for await (const chunk of request) body += String(chunk);
        expect(request.headers.authorization).toBe(`Bearer ${bearer}`);
        let result: unknown;
        if (request.url === '/v1/account/encryption/currentness') {
          result = legacyE2eeCurrentness;
        } else if (request.url?.endsWith('/encryption-access')) {
          result = { v: 1, accountId: context.accountId, tokenId: context.tokenId, encryptionAccess };
        } else if (request.url?.endsWith('/v1/machines')) {
          result = persistentMachineBootstrap;
        } else {
          const envelope = ExternalActionRequestEnvelopeV2Schema.parse(JSON.parse(body));
          const actionId = decodeURIComponent(request.url!.split('/').at(-1)!);
          const binding = { serverIdentityId: context.serverIdentityId, accountId: context.accountId,
            credentialId: context.tokenId, actionId, requestId: envelope.requestId, target: envelope.target! };
          const opened = openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding, material });
          invoked.push({ actionId, target: envelope.target, contentAccess: Boolean(opened?.apiTokenContentAccess) });
          if (actionId === 'sessions.subagents.list') expect(opened?.input).toEqual({ sessionId: childSessionId });
          const output = actionId === 'sessions.subagents.list'
            ? { rows: [], nextBeforeSeq: null }
            : { rows: [] };
          result = prepareExternalActionResponseV2({ request: envelope, binding, material, executedMachineId: 'machine-1',
            randomBytes: (length) => new Uint8Array(length).fill(4), execution: { ok: true, result: output } }).response;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(result));
      })().catch((error: unknown) => { failures.push(error); response.writeHead(500); response.end('{}'); });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const endpoint = `http://127.0.0.1:${address.port}`;
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN']);
    try {
      await withTempDir('happier-cli-token-invoke-', async (homeDir) => {
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: endpoint, HAPPIER_WEBAPP_URL: endpoint, HAPPIER_TOKEN: undefined });
        reloadConfiguration();
        if (directDaemon) {
          await mkdir(join(homeDir, 'servers', 'cloud'), { recursive: true });
          await writeFile(join(homeDir, 'servers', 'cloud', 'daemon.state.json'), JSON.stringify({ pid: process.pid,
            httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'test', machineId: 'machine-1' }));
        }
        await withCliApiToken(token, async () => {
          const credentials = await readStoredCredentials();
          if (!credentials) throw new Error('Expected invocation credential');
          // The real external MCP server, Action bridge, PAT executor and SDK; Home HTTP is the boundary.
          const { mcp } = runWithServerHttpBaseUrl(endpoint, () => createExternalMcpServer({ credentials, machineId: 'machine-1' }));
          const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
          const client = new Client({ name: 'pat-mcp-invoke', version: '1' });
          try {
            await mcp.connect(serverTransport);
            await client.connect(clientTransport);
            const reply = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
              actionId: 'action.invoke', input: { action: { pluginId: 'happier.database', localId: 'rows/read' }, input: {} },
              machineId: 'machine-1' } }));
            if (failures.length) throw new AggregateError(failures, 'HTTP fixture failed');
            expect(reply.isError, JSON.stringify(reply)).not.toBe(true);
            const childList = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
              actionId: 'sessions.subagents.list', input: { sessionId: childSessionId },
            } }));
            if (failures.length) throw new AggregateError(failures, 'HTTP fixture failed');
            expect(childList.isError, JSON.stringify(childList)).not.toBe(true);
            const childListText = childList.content.find(part => part.type === 'text');
            expect(childListText && childListText.type === 'text' && JSON.parse(childListText.text))
              .toEqual({ rows: [], nextBeforeSeq: null });
            const missingTarget = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute', arguments: {
              actionId: 'sessions.subagents.list', input: {},
            } }));
            expect(requests.filter(path => path.endsWith('/session.list'))).toEqual([]);
            expect(missingTarget.isError).toBe(true);
            const refusal = missingTarget.content.find(part => part.type === 'text');
            expect(refusal && refusal.type === 'text' && JSON.parse(refusal.text)).toMatchObject({ errorCode: 'target_required' });
          } finally {
            await client.close();
            await mcp.close();
          }
          const { mcp: boundMcp } = runWithServerHttpBaseUrl(endpoint, () => createExternalMcpServer({
            credentials, machineId: 'machine-1', defaultSessionId: childSessionId,
          }));
          const [boundClientTransport, boundServerTransport] = InMemoryTransport.createLinkedPair();
          const boundClient = new Client({ name: 'pat-mcp-bound-child', version: '1' });
          try {
            await boundMcp.connect(boundServerTransport);
            await boundClient.connect(boundClientTransport);
            const childList = CallToolResultSchema.parse(await boundClient.callTool({ name: 'action_execute', arguments: {
              actionId: 'sessions.subagents.list', input: {},
            } }));
            expect(childList.isError, JSON.stringify(childList)).not.toBe(true);
            const childListText = childList.content.find(part => part.type === 'text');
            expect(childListText && childListText.type === 'text' && JSON.parse(childListText.text))
              .toEqual({ rows: [], nextBeforeSeq: null });
          } finally {
            await boundClient.close();
            await boundMcp.close();
          }
        });
        expect(failures).toEqual([]);
        expect(invoked).toEqual([
          { actionId: 'action.invoke', target: { kind: 'machine', machineId: 'machine-1' }, contentAccess: true },
          { actionId: 'sessions.subagents.list', target: { kind: 'machine', machineId: 'machine-1' }, contentAccess: false },
          { actionId: 'sessions.subagents.list', target: { kind: 'machine', machineId: 'machine-1' }, contentAccess: false },
        ]);
      });
    } finally {
      env.restore(); reloadConfiguration();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('targets the Machine an external MCP action_execute names, as the SDK does', async () => {
    // Parity with SDK/HTTP: `machineId` on the envelope is the protected SDK
    // target; Home admission alone decides whether the requester may reach it.
    const material = { type: 'dataKey' as const, machineKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1) };
    const context = { serverIdentityId: 'srv_sdk', accountId: 'account-1', tokenId: '123e4567-e89b-42d3-a456-426614174000',
      contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=' };
    const wrappingSecret = new Uint8Array(32).fill(7);
    const bearer = `hap_v1_${context.tokenId}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
    const token = formatAccountApiTokenCredentialV1({ bearer, wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      serverIdentityId: context.serverIdentityId, accountId: context.accountId, contentPublicKey: context.contentPublicKey });
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret, contentPrivateKey: material.machineKey,
      randomBytes: (length) => new Uint8Array(length).fill(3) });
    const invoked: unknown[] = [];
    const failures: unknown[] = [];
    const server = createServer((request, response) => {
      void (async () => {
        let body = '';
        for await (const chunk of request) body += String(chunk);
        let status = 200;
        let result: unknown;
        if (request.url === '/v1/account/encryption/currentness') {
          result = legacyE2eeCurrentness;
        } else if (request.url?.endsWith('/encryption-access')) {
          result = { v: 1, accountId: context.accountId, tokenId: context.tokenId, encryptionAccess };
        } else if (request.url?.endsWith('/v1/machines')) {
          result = ExternalActionMachineBootstrapListV1Schema.parse([...persistentMachineBootstrap,
            { id: 'bed-machine', kind: 'persistent', active: true, revokedAt: null, replacedByMachineId: null }]);
        } else {
          const envelope = ExternalActionRequestEnvelopeV2Schema.parse(JSON.parse(body));
          const actionId = decodeURIComponent(request.url!.split('/').at(-1)!);
          invoked.push(envelope.target);
          const machineId = envelope.target?.kind === 'machine' ? envelope.target.machineId : '';
          if (machineId === 'foreign-machine') {
            // Home's real refusal for a Machine the requester cannot reach.
            status = 409;
            result = { error: 'invalid_request', code: 'target_not_local', requestId: envelope.requestId };
          } else {
            const binding = { serverIdentityId: context.serverIdentityId, accountId: context.accountId,
              credentialId: context.tokenId, actionId, requestId: envelope.requestId, target: envelope.target! };
            result = prepareExternalActionResponseV2({ request: envelope, binding, material, executedMachineId: machineId,
              randomBytes: (length) => new Uint8Array(length).fill(4),
              execution: { ok: true, result: { rows: [{ id: `${machineId}-row` }] } } }).response;
          }
        }
        response.writeHead(status, { 'content-type': 'application/json' });
        response.end(JSON.stringify(result));
      })().catch((error: unknown) => { failures.push(error); response.writeHead(500); response.end('{}'); });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const endpoint = `http://127.0.0.1:${address.port}`;
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN']);
    try {
      await withTempDir('happier-cli-token-mcp-target-', async (homeDir) => {
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: endpoint, HAPPIER_WEBAPP_URL: endpoint, HAPPIER_TOKEN: undefined });
        reloadConfiguration();
        await withCliApiToken(token, async () => {
          const credentials = await readStoredCredentials();
          if (!credentials) throw new Error('Expected invocation credential');
          const { mcp } = runWithServerHttpBaseUrl(endpoint, () => createExternalMcpServer({ credentials, machineId: 'machine-1' }));
          const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
          const client = new Client({ name: 'pat-mcp-target', version: '1' });
          const readRows = async (machineId?: string) => CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
            arguments: { actionId: 'action.invoke', input: { action: { pluginId: 'happier.database', localId: 'rows/read' }, input: {} },
              ...(machineId ? { machineId } : {}) } }));
          try {
            await mcp.connect(serverTransport);
            await client.connect(clientTransport);
            const bed = await readRows('bed-machine');
            const foreign = await readRows('foreign-machine');
            const omitted = await readRows();
            if (failures.length) throw new AggregateError(failures, 'HTTP fixture failed');
            expect(bed.isError, JSON.stringify(bed)).not.toBe(true);
            expect(JSON.stringify(bed.content)).toContain('bed-machine-row');
            expect(foreign.isError).toBe(true);
            expect(JSON.stringify(foreign.content)).toContain('target_not_local');
            expect(omitted.isError, JSON.stringify(omitted)).not.toBe(true);
            expect(JSON.stringify(omitted.content)).toContain('machine-1-row');
          } finally {
            await client.close();
            await mcp.close();
          }
        });
        expect(failures).toEqual([]);
        expect(invoked).toEqual([{ kind: 'machine', machineId: 'bed-machine' }, { kind: 'machine', machineId: 'foreign-machine' },
          { kind: 'machine', machineId: 'machine-1' }]);
      });
    } finally {
      env.restore(); reloadConfiguration();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });

  it('keeps a protected direct-daemon Board effect bound to its exact Session target', async () => {
    const material = { type: 'dataKey' as const, machineKey: Uint8Array.from({ length: 32 }, (_, i) => i + 1) };
    const context = { serverIdentityId: 'srv_sdk', accountId: 'account-1', tokenId: '123e4567-e89b-42d3-a456-426614174000',
      contentPublicKey: 'B6N8vBQgk8i3VdwbEOhstCY3StFqqFPtC9/AsrhtHHw=' };
    const wrappingSecret = new Uint8Array(32).fill(7);
    const bearer = `hap_v1_${context.tokenId}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
    const token = formatAccountApiTokenCredentialV1({ bearer, wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      serverIdentityId: context.serverIdentityId, accountId: context.accountId, contentPublicKey: context.contentPublicKey });
    const encryptionAccess = wrapApiTokenEncryptionAccessV1({ context, wrappingSecret, contentPrivateKey: material.machineKey,
      randomBytes: (length) => new Uint8Array(length).fill(3) });
    const sessionId = 'c123456789012345678901234';
    const revision = 'ssr1.AAAACHN5c3JlY18xAAAAAQ';
    const captured: Array<Readonly<{ path: string; body: string }>> = [];
    const failures: unknown[] = [];
    const server = createServer((request, response) => {
      void (async () => {
        let body = '';
        for await (const chunk of request) body += String(chunk);
        captured.push({ path: request.url ?? '', body });
        expect(request.headers.authorization).toBe(`Bearer ${bearer}`);
        let result: unknown;
        if (request.url === '/v1/account/encryption/currentness') {
          result = legacyE2eeCurrentness;
        } else if (request.url?.endsWith('/encryption-access')) {
          result = { v: 1, accountId: context.accountId, tokenId: context.tokenId, encryptionAccess };
        } else if (request.url?.endsWith('/v1/machines')) {
          // Session targets also use the real Runner bootstrap projection before
          // sealing. This ordinary daemon has no Runner Session claim.
          result = persistentMachineBootstrap;
        } else {
          const envelope = ExternalActionRequestEnvelopeV2Schema.parse(JSON.parse(body));
          expect(envelope.target).toEqual({ kind: 'session', sessionId });
          const actionId = decodeURIComponent(request.url!.split('/').at(-1)!);
          expect(actionId).toBe('session.board.item.upsert');
          const binding = { serverIdentityId: context.serverIdentityId, accountId: context.accountId,
            credentialId: context.tokenId, actionId, requestId: envelope.requestId, target: envelope.target! };
          expect(openExternalActionRequestV2({ projectMachineRuntimeDemand: projectExternalActionMachineRuntimeDemandV1, envelope, binding, material })?.input).toMatchObject({
            sessionId,
            itemId: 'private-item-sentinel',
            item: { title: 'private-title-sentinel' },
          });
          result = prepareExternalActionResponseV2({ request: envelope, binding, material, executedMachineId: 'machine-1',
            randomBytes: (length) => new Uint8Array(length).fill(4), execution: { ok: true, result: {
              v: 1, serverId: 'cloud', sessionId,
              result: { operation: 'upsert_item', itemId: 'private-item-sentinel', outcome: 'created', itemRevision: revision, layoutRevision: revision },
              destination: { tabId: 'overview', width: 'wide' },
              preview: { title: 'private-title-sentinel', sourceKind: 'declarative' },
            } } }).response;
        }
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(JSON.stringify(result));
      })().catch((error: unknown) => { failures.push(error); response.writeHead(500); response.end('{}'); });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Expected TCP address');
    const endpoint = `http://127.0.0.1:${address.port}`;
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_TOKEN']);
    try {
      await withTempDir('happier-cli-encrypted-board-', async (homeDir) => {
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_SERVER_URL: endpoint, HAPPIER_WEBAPP_URL: endpoint, HAPPIER_TOKEN: undefined });
        reloadConfiguration();
        await mkdir(join(homeDir, 'servers', 'cloud'), { recursive: true });
        await writeFile(join(homeDir, 'servers', 'cloud', 'daemon.state.json'), JSON.stringify({ pid: process.pid,
          httpPort: address.port, startedAt: Date.now(), startedWithCliVersion: 'test', machineId: 'machine-1' }));
        await withCliApiToken(token, async () => {
          const credentials = await readStoredCredentials();
          if (!credentials) throw new Error('Expected invocation credential');
          const executor = createCliActionExecutorFromCredentials({ credentials, serverId: 'cloud', serverApiUrl: endpoint, machineId: 'machine-1' });
          await expect(executor.execute('session.board.item.upsert', {
            sessionId,
            itemId: 'private-item-sentinel',
            expectedItemRevision: null,
            item: {
              v: 1,
              title: 'private-title-sentinel',
              frame: 'card',
              height: { mode: 'auto', fallback: 'regular' },
              source: { kind: 'declarative', document: { version: 1, root: { kind: 'markdown', text: 'private-body-sentinel' } } },
            },
            placement: { tabId: 'overview', tabTitle: 'Overview', width: 'wide' },
          }, { surface: 'cli' })
            .catch((error: unknown) => { if (failures.length) throw new AggregateError(failures, 'HTTP fixture failed'); throw error; }))
            .resolves.toMatchObject({ ok: true, result: { sessionId, result: { operation: 'upsert_item', outcome: 'created' } } });
        });
        expect(failures).toEqual([]);
        expect(captured.map(({ path }) => path)).toEqual([
          '/v1/machines',
          '/v1/auth/api-tokens/encryption-access',
          '/v1/account/encryption/currentness',
          '/v1/actions/session.board.item.upsert',
        ]);
        expect(JSON.stringify(captured)).not.toContain('sentinel');
        expect(JSON.stringify(captured)).not.toContain(token);
      });
    } finally {
      env.restore(); reloadConfiguration();
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
    }
  });
});
