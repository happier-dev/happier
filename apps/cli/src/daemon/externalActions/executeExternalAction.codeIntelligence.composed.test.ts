import { randomUUID } from 'node:crypto';
import axios from 'axios';
import nacl from 'tweetnacl';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createActionExecutor } from '@happier-dev/protocol/actions/actionExecutor';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createActionAutomationPortV1 } from '@happier-dev/protocol/actions/executor/actionAutomationAdmission';
import { computeExternalActionRequestEnvelopeDigestV1 } from '@happier-dev/protocol/actions/externalActionExecutionAuthorization';
import { DaemonLspQueryRequestSchema } from '@happier-dev/protocol/machines/languageIntelligence';
import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { testAccountActionCustody } from '@/rpc/handlers/externalAction.testkit';
import { createCliActionDeps } from '@/session/actions/createCliActionDeps';
import type { MachineActionDirectTargetTransport } from '@/session/actions/createCliActionDeps';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { executeExternalAction } from './executeExternalAction';

const position = { line: 1, character: 0 };
const preview = { operation: { kind: 'preview' } };
const cases = [
  ['code.format.apply', 'formatting', preview],
  ['code.format.apply', 'rangeFormatting', { operation: { kind: 'preview', range: {
    start: { line: 0, character: 0 }, end: { line: 0, character: 3 },
  } } }],
  ['code.imports.organize', 'organizeImports', preview],
  ['code.hover.get', 'hover', position],
  ['code.definition.get', 'definition', position],
  ['code.references.list', 'references', position],
  ['code.symbols.list', 'documentSymbols', {}],
  ['code.symbols.workspace', 'workspaceSymbol', { query: 'value' }],
  ['code.diagnostics.list', 'diagnostics', { scope: 'document' }],
  ['code.rename.preview', 'prepareRename', position],
  ['code.rename.preview', 'rename', { ...position, newName: 'updated' }],
  ['code.file.rename.preview', 'willRenameFiles', { newPath: 'renamed.ts' }],
  ['code.codeActions.list', 'codeActions', position],
  ['code.completion.list', 'completion', position],
  ['code.signature.get', 'signatureHelp', position],
  ['code.typeDefinition.get', 'typeDefinition', position],
  ['code.implementation.get', 'implementation', position],
  ['code.callHierarchy.get', 'callHierarchy', { ...position, hierarchy: { direction: 'prepare' } }],
] as const;

const machineId = 'session-machine';
const installationId = 'session-installation';
const home = 'code-home';
const homeUrl = 'https://code-home.test';
const requester = 'requester';
const custodian = 'installed-account';
const target = { kind: 'machine', machineId } as const;
const installationKey = nacl.sign.keyPair().secretKey;

it.each(cases)('runs signed CLI and Agent %s (%s) on the admitted Machine', async (actionId, kind, operand) => {
  const observations = [];
  let callerMachineId = machineId;
  // Home owns the caller's Session and Account records used for approval context.
  const get = vi.spyOn(axios, 'get').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/account/encryption/currentness') return { status: 200, data: {
      mode: 'plain', version: 1, updatedAt: 1, signingKeyFingerprint: null, contentKeyFingerprint: null,
    } };
    if (path === '/v2/sessions/caller-session') return { status: 200, data: { session: createSessionRecordFixture({
      id: 'caller-session', active: true, encryptionMode: 'plain', dataEncryptionKey: null, share: null,
      metadata: JSON.stringify({ machineId: callerMachineId, path: '/caller', permissionMode: 'default' }),
    }) } };
    if (path === '/v2/account/settings') return { status: 200, data: { content: { t: 'plain', v: {} }, version: 1 } };
    throw new Error(`Unexpected Home GET ${path}`);
  });
  const fetchHome = vi.spyOn(globalThis, 'fetch').mockImplementation(async url => {
    const path = new URL(String(url)).pathname;
    if (path === '/v1/features' || path === '/v1/features/authenticated') {
      return Response.json({ features: {}, capabilities: { serverIdentity: { serverIdentityId: home } } });
    }
    throw new Error(`Unexpected Home fetch ${path}`);
  });
  onTestFinished(() => { get.mockRestore(); fetchHome.mockRestore(); });
  for (const surface of ['cli', 'agent'] as const) {
    // The Agent's Session can be on the receiving computer or on another one.
    for (const remote of surface === 'agent' ? [false, true] : [true]) {
      callerMachineId = remote ? 'caller-machine' : machineId;
      const sessionActionOrigin = surface === 'agent' ? {
        v: 1 as const, caller: { kind: 'session' as const, sessionId: 'caller-session', starterDepth: 0, turnDepth: 0 },
        sourceTurnId: 'caller-turn', callerPermissionMode: 'default' as const, requestId: randomUUID(),
      } : undefined;
      const requestId = sessionActionOrigin?.requestId ?? randomUUID();
      const input = { machineId, rootPath: '/work', path: 'example.ts', languageId: 'typescript', ...operand };
      const envelope = { v: 1 as const, requestId, target, input };
      const authentication = { kind: 'account' as const, tokenEpoch: 0 };
      const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', binding: {
        accountId: requester, custodianAccountId: custodian, authentication, accountEncryptionMode: 'plain',
        serverIdentityId: home, machineId, installationId, actionId, requestId, target,
        requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
        ...(sessionActionOrigin ? { sessionActionOrigin, sessionActionSource: remote
          ? { machineId: 'caller-machine', installationId: 'caller-installation' }
          : { machineId, installationId } } : {}),
      } });
      // Home verification and the native language tool are external boundaries.
      const invoke = vi.fn<MachineActionDirectTargetTransport['invoke']>(async (method, raw, options) => {
        expect(method).toBe(RPC_METHODS.DAEMON_LSP_QUERY);
        expect(DaemonLspQueryRequestSchema.parse(raw)).toMatchObject({ kind, path: input.path, text: 'disk' });
        expect(options?.localActionContext?.externalActionExecutionAuthorization?.binding.accountId).toBe(requester);
        expect(options?.localActionContext?.actionCaller).toMatchObject(sessionActionOrigin?.caller ?? { kind: 'host' });
        return { status: 'loading' };
      });
      const credentials = { token: 'installed-credentials', encryption: null, credentialProvenance: 'stored_session' as const };
      const deps = createCliActionDeps({ token: credentials.token, credentials,
        sessionId: '', mode: 'plain', ctx: null, serverId: home, serverIdentityId: home, serverHttpBaseUrl: homeUrl,
        externalActionMachineInstallationId: installationId, externalActionMachineRequestPrivateKey: installationKey,
        machineActionDirectTargetTransport: { machineId, invoke },
      });
      const executor = createActionExecutor({ ...deps, actionAutomations: createActionAutomationPortV1({
        accountId: requester, seed: async () => ({ v: 1, rows: [] }), settle: async () => {},
      }) });
      const result = await executeExternalAction({
        actionId, envelope, executionAuthorization: authorization,
        principal: { accountId: requester, authentication, authority: 'account_automation',
          ...(sessionActionOrigin ? { sessionActionOrigin } : {}) },
        currentMachineId: machineId, currentAccountId: custodian, currentServerId: home,
        currentInstallationId: installationId, externalActionMachineRequestPrivateKey: installationKey,
        receivingCustody: testAccountActionCustody, verifyExecutionAuthorization: async ({ authorization: presented }) =>
          presented.token === authorization.token,
        resolveTarget: async () => target, executor, surface: 'cli',
        machineAdmission: { actorAccountId: requester, custodianAccountId: custodian, machineId,
          installationId, role: 'use', encryptionMode: 'plain' },
      });
      observations.push({ surface, remote, calls: invoke.mock.calls.length,
        execution: result.kind === 'response' ? result.response.execution : result });
    }
  }
  expect(observations, JSON.stringify(observations)).toMatchObject([
    { surface: 'cli', remote: true, calls: 1, execution: { ok: true, result: { status: 'loading' } } },
    { surface: 'agent', remote: false, calls: 1, execution: { ok: true, result: { status: 'loading' } } },
    { surface: 'agent', remote: true, calls: 1, execution: { ok: true, result: { status: 'loading' } } },
  ]);
});

it.each([
  { receivingMachine: 'another-machine', principalAccount: requester, reason: 'authorization_machine' },
  { receivingMachine: machineId, principalAccount: 'another-account', reason: 'authorization_principal' },
])('refuses Format at signed ingress for $reason', async ({ receivingMachine, principalAccount, reason }) => {
  const actionId = 'code.format.apply';
  const requestId = randomUUID();
  const input = { machineId, rootPath: '/work', path: 'example.ts', ...preview };
  const envelope = { v: 1 as const, requestId, target, input };
  const authentication = { kind: 'account' as const, tokenEpoch: 0 };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-proof', binding: {
    accountId: requester, custodianAccountId: custodian, authentication, accountEncryptionMode: 'plain',
    serverIdentityId: home, machineId, installationId, actionId, requestId, target,
    requestEnvelopeDigest: computeExternalActionRequestEnvelopeDigestV1(envelope),
  } });
  const executor = createActionExecutor({});
  const result = await executeExternalAction({
    actionId, envelope, executionAuthorization: authorization,
    principal: { accountId: principalAccount, authentication, authority: 'account_automation' },
    currentMachineId: receivingMachine, currentAccountId: custodian, currentServerId: home,
    currentInstallationId: installationId, externalActionMachineRequestPrivateKey: installationKey,
    receivingCustody: testAccountActionCustody, verifyExecutionAuthorization: async () => true,
    resolveTarget: async () => target, executor, surface: 'cli',
  });
  const refusal = result.kind === 'response' ? result.response.execution : result;
  expect(refusal).toMatchObject({
    errorCode: 'invalid_envelope', failureCause: { nativeErrorReason: reason },
  });
});
