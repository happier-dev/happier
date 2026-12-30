import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OS_USER_FILESYSTEM_ACCESS_POLICY } from '@/rpc/handlers/fileSystem/accessPolicy/filesystemAccessPolicy';
import { openLocalWorktreeCheckout } from '@/rpc/handlers/fileSystem/worktreeCheckout';
import type { PluginActionsServiceSeed } from '../services/actions';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions';
import { PluginError } from '@happier-dev/plugin-sdk';
import { expect, it } from 'vitest';
import { createExternalActionRuntime } from '@/daemon/externalActions/externalActionRuntime.testkit';
import { createHostActionOperationRuntime } from '@/daemon/actionOperations/createHostActionOperationRuntime';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { prepareApiTokenDeploymentAccountProjection, readRequesterTokenAccountKvCredentials } from '@/daemon/sessionEncryption/requesterAccountActionProjection';
import { executeContributedAction } from './executeContributedAction';

it('keeps CLI observation attached to the handler after a native child accepts approval', async () => {
  let seed: PluginActionsServiceSeed | undefined;
  let finish!: () => void;
  const effect = new Promise<void>(resolve => { finish = resolve; });
  const approval = { kind: 'approval_request_created' as const, artifactId: 'child-approval', actionId: 'scm.reviewWorkspace.materializePrepared' };
  const progress: unknown[] = [];
  const runtime = createExternalActionRuntime('global', 'acme.cli-operation', async () => {
    // The fixture's native effect publishes through the real invocation ports.
    seed!.finiteOperation!.operationOwnerUpdate.update({ progress: { phase: 'waiting_for_approval', label: 'Waiting for approval', approval } });
    seed!.finiteOperation!.operationAcceptance.accept(approval);
    await effect;
    throw new PluginError({ code: 'review_start_refused', message: 'Reviewer start was refused' });
  }, undefined, undefined, value => { seed = value; }, undefined, 'safe', undefined,
  { surfaces: ['cli'], operation: { version: 1, visibility: 'activity', progress: 'indeterminate', presentation: { onStart: 'activity' } } });
  const host = createHostActionOperationRuntime({ machineId: 'machine', serverId: 'home', resolveAccountId: async () => 'account' });
  const approvalContext = { surface: 'cli', runtimeAccountId: 'account', serverId: 'home',
    operationOwnerUpdate: { update: update => { progress.push(update); } } } satisfies ActionExecutorContext;
  let settled = false;
  const pending = executeContributedAction({ runtimeRegistry: runtime, actionId: 'acme.cli-operation/inspect', input: {},
    approvalContext, context: { ...approvalContext, observePluginExecution: host.observePluginExecution },
    actionsSettings: { v: 1, actions: {} } }).then(result => { settled = true; return result; });
  try {
    await expect.poll(() => progress.length > 0 || settled).toBe(true);
    expect(settled).toBe(false);
    expect(progress).toContainEqual({ progress: { phase: 'waiting_for_approval', label: 'Waiting for approval', approval } });
    finish();
    await expect(pending).resolves.toMatchObject({ matched: true, result: { ok: false, errorCode: 'review_start_refused' } });
  } finally { finish(); await pending; }
});

it.each(['agent', 'mcp'] as const)('observes a contributed %s operation through terminal settlement after admission', async surface => {
  let finish!: () => void;
  const effect = new Promise<void>(resolve => { finish = resolve; });
  const runtime = createExternalActionRuntime('global', 'acme.operation', async context => {
    if (context.operation?.accept) throw new PluginError({ code: 'private_acceptance_exposed' });
    await effect;
  },
    undefined, undefined, undefined, undefined, 'safe', undefined,
    { surfaces: [surface], operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' } } });
  const host = createHostActionOperationRuntime({ machineId: 'machine', serverId: 'home',
    resolveAccountId: async () => 'account', generateOperationId: () => 'contributed-operation' });
  const context = { surface, runtimeAccountId: 'account', serverId: 'home',
    observePluginExecution: host.observePluginExecution };
  try {
    expect(await executeContributedAction({ runtimeRegistry: runtime, actionId: 'acme.operation/inspect',
      input: {}, context, actionsSettings: { v: 1, actions: {} } }))
      .toMatchObject({ matched: true, result: { ok: true, result: {
        status: 'accepted', operationId: 'contributed-operation', machineId: 'machine',
      } } });
    finish();
    expect(await host.runner.waitForTerminal({ accountId: 'account', machineId: 'machine' }, 'contributed-operation'))
      .toMatchObject({ state: 'succeeded', result: { surface } });
  } finally { finish(); }
});

it('keeps the admitted PAT Account projection after the contributed MCP operation returns its receipt', async () => {
  const accountId = 'token-account';
  const machineId = 'machine';
  const operationId = 'mcp-pat-operation';
  const authorization: ExternalActionExecutionAuthorizationV1 = {
    ...ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-action-execution', binding: {
      serverIdentityId: 'srv_home', accountId, principalId: accountId, custodianAccountId: accountId,
      machineId, installationId: 'installation', actionId: 'action.invoke', requestId: 'mcp-token-action',
      requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
      accountEncryptionMode: 'plain', credentialId: '11111111-1111-4111-8111-111111111111', grant: API_TOKEN_FULL_GRANT_V1,
    } }),
    // Substitute the Home HTTP boundary and exercise the real projection, handler and operation owner.
    requesterHttpProjection: { accountId, serverId: 'srv_home', serverIdentityId: 'srv_home',
      serverHttpBaseUrl: 'https://token.test', accountEncryptionMode: 'plain',
      isCurrent: async () => true, createRequestHeaders: async () => ({ 'x-test-root': 'signed' }) },
  };
  const projection = await prepareApiTokenDeploymentAccountProjection(authorization);
  if (!projection) throw new Error('Expected the signed PAT projection');
  const { promise: receiptReturned, resolve: finish } = Promise.withResolvers<void>();
  const runtime = createExternalActionRuntime('global', 'acme.pat-operation', async context => {
    if (context.operation?.accept) throw new PluginError({ code: 'private_acceptance_exposed' });
    await receiptReturned;
    if (!await authorization.requesterAccountProjection?.isCurrent()
      || readRequesterTokenAccountKvCredentials(authorization)?.token !== authorization.token) {
      throw new PluginError({ code: 'requester_projection_retired', message: 'Admitted requester Account projection retired' });
    }
  }, undefined, undefined, undefined, undefined, 'safe', undefined,
  { surfaces: ['mcp'], operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' } } });
  const host = createHostActionOperationRuntime({ machineId, serverId: 'srv_home',
    resolveAccountId: async () => accountId, generateOperationId: () => operationId });
  const actionContext = { surface: 'mcp', runtimeAccountId: accountId, serverId: 'srv_home',
    externalActionExecutionAuthorization: authorization } satisfies ActionExecutorContext;
  try {
    expect(await executeContributedAction({ runtimeRegistry: runtime, actionId: 'acme.pat-operation/inspect',
      input: {}, approvalContext: actionContext, context: { ...actionContext, observePluginExecution: host.observePluginExecution },
      actionsSettings: { v: 1, actions: {} } })).toMatchObject({ matched: true, result: { ok: true,
      result: { status: 'accepted', operationId, machineId } } });
    projection.dispose();
    finish();
    expect(await host.runner.waitForTerminal({ accountId, machineId }, operationId))
      .toMatchObject({ state: 'succeeded', result: { surface: 'mcp' } });
    expect(host.store.get({ accountId: 'another-account', machineId }, operationId)).toBeNull();
    await expect.poll(() => readRequesterTokenAccountKvCredentials(authorization)).toBeUndefined();
  } finally { projection.dispose(); finish(); }
});

it.each(['close', 'cancel', 'reload'] as const)('keeps App acceptance private through %s', async end => {
  const directory = await mkdtemp(join(tmpdir(), 'plugin-operation-'));
  const name = 'document.docx';
  const original = Buffer.from('opened edition');
  const edited = Buffer.from('last words');
  const expectedHash = createHash('sha256').update(original).digest('hex');
  const operationId = 'plugin-operation';
  const scope = { accountId: 'requester', machineId: 'machine' };
  const host = createHostActionOperationRuntime({ machineId: scope.machineId, serverId: 'home',
    resolveAccountId: async () => scope.accountId, generateOperationId: () => operationId });
  const launched = { editorUrl: 'https://editor.test/private-launch' };
  const close = Promise.withResolvers<void>();
  const caller = new AbortController();
  const checkout: { writer?: NonNullable<Awaited<ReturnType<typeof openLocalWorktreeCheckout>>> } = {};
  const requestId = 'open-request';
  const runtime = createExternalActionRuntime('global', 'acme.private-operation', undefined,
    undefined, undefined, undefined, undefined, 'safe', undefined, {
      surfaces: ['ui', 'agent', 'mcp'], placementBindings: [],
      operation: { version: 1, visibility: 'activity', progress: 'reported', cancellation: 'supported',
        presentation: { onStart: 'current' } },
      resultSchema: { oneOf: [
        { type: 'object', required: ['editorUrl'], properties: { editorUrl: { type: 'string' } }, additionalProperties: false },
        { type: 'object', required: ['closed'], properties: { closed: { type: 'boolean' } }, additionalProperties: false },
      ] },
      async run(_input, context) {
        const writer = await openLocalWorktreeCheckout({ rootPath: directory, signal: context.signal,
          accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
        if (!writer) throw new Error('Expected a real guarded writer');
        checkout.writer = writer;
        const accept = context.operation?.accept;
        if (!accept) throw new PluginError({ code: 'private_acceptance_unavailable' });
        context.signal.addEventListener('abort', () => close.resolve(), { once: true });
        accept(launched);
        accept({ unexpected: 'invalid duplicate' });
        context.operation?.update({ label: 'Editing' });
        await close.promise;
        accept({ editorUrl: 'https://editor.test/late-launch' });
        context.signal.throwIfAborted();
        return { closed: true };
      },
    });
  const context = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    actionRequestId: requestId, runtimeAccountId: scope.accountId, serverId: 'home' } satisfies ActionExecutorContext;
  const invoke = (actionContext: ActionExecutorContext) => executeContributedAction({
    runtimeRegistry: runtime, actionId: 'acme.private-operation/inspect', input: {}, approvalContext: actionContext,
    context: { ...actionContext, observePluginExecution: host.observePluginExecution, signal: caller.signal },
    actionsSettings: { v: 1, actions: {} } });
  try {
    await writeFile(join(directory, name), original);
    const first = await invoke(context);
    expect(first.matched && (first.result.ok ? 'accepted' : first.result.errorCode)).toBe('accepted');
    expect(first).toMatchObject({ matched: true, result: { ok: true, result: launched } });
    const writer = checkout.writer;
    if (!writer) throw new Error('Expected the original writer');
    await expect(invoke(context)).resolves.toMatchObject({ matched: true, result: { ok: true,
      result: { status: 'accepted', operationId } } });
    expect(host.store.get(scope, operationId)).toMatchObject({ state: 'running', progress: { label: 'Editing' } });
    expect(JSON.stringify(host.store.get(scope, operationId))).not.toContain('https://editor.test');
    expect(host.store.get({ ...scope, accountId: 'other' }, operationId)).toBeNull();
    caller.abort();
    await expect(writer.replaceFile({ path: name, expectedHash, bytes: edited })).resolves.toMatchObject({ success: true });
    if (end === 'cancel') expect(host.runner.cancel(scope, operationId)).toEqual({ kind: 'requested' });
    else if (end === 'reload') runtime.targetActionInvocations?.dispose();
    else close.resolve();
    const record = await host.runner.waitForTerminal(scope, operationId);
    if (end === 'close') expect(record).toMatchObject({ state: 'succeeded', result: { closed: true } });
    else expect(record?.state).toMatch(/^(failed|cancelled)$/);
    expect(JSON.stringify(record)).not.toContain('https://editor.test');
    await expect(writer.replaceFile({ path: name, expectedHash, bytes: edited })).rejects.toThrow();
    expect(await readFile(join(directory, name))).toEqual(edited);
  } finally {
    close.resolve();
    await rm(directory, { recursive: true, force: true });
  }
});

it('returns plugin_action_result_schema_invalid to the App when the first accept fails the Action output schema', async () => {
  const accountId = 'owner';
  const machineId = 'machine';
  const host = createHostActionOperationRuntime({ machineId, serverId: 'home', resolveAccountId: async () => accountId });
  let continued = false;
  const runtime = createExternalActionRuntime('global', 'acme.invalid-operation', undefined,
    undefined, undefined, undefined, undefined, 'safe', undefined, {
      surfaces: ['ui'], placementBindings: [],
      operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' } },
      resultSchema: { type: 'object', required: ['closed'], properties: { closed: { type: 'boolean' } }, additionalProperties: false },
      async run(_input, context) {
        context.operation?.accept?.({ unexpected: 'invalid' });
        continued = true;
        return { closed: true };
      },
    });
  const actionContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    serverId: 'home', runtimeAccountId: accountId, actionRequestId: 'invalid-open' } satisfies ActionExecutorContext;
  expect(await executeContributedAction({ runtimeRegistry: runtime, actionId: 'acme.invalid-operation/inspect',
    input: {}, approvalContext: actionContext, context: { ...actionContext, observePluginExecution: host.observePluginExecution },
    actionsSettings: { v: 1, actions: {} } })).toMatchObject({ matched: true, result: { ok: false, errorCode: 'plugin_action_result_schema_invalid' } });
  expect(continued).toBe(false);
});

it.each([
  { accountEncryptionMode: 'plain', accountId: 'guest' },
  { accountEncryptionMode: 'e2ee', accountId: 'guest' },
  { accountEncryptionMode: undefined, accountId: 'owner' },
] as const)('limits acceptance to the original App caller for $accountEncryptionMode ($accountId)', async ({ accountEncryptionMode, accountId }) => {
  const machineId = 'machine';
  const serverId = 'srv_home';
  const requestId = 'guest-app-open';
  const operationId = 'guest-operation';
  const scope = { accountId, machineId };
  const launch = { editorUrl: 'https://editor.test/private-launch' };
  const close = Promise.withResolvers<void>();
  // Substitute verified ingress. The daemon requires v2 for an admitted E2EE Account.
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'signed-action-execution', binding: {
    serverIdentityId: serverId, accountId, custodianAccountId: 'owner',
    authentication: { kind: 'account', tokenEpoch: 0 }, accountEncryptionMode,
    machineId, installationId: 'installation', actionId: 'action.invoke', requestId,
    requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
  } });
  const actionContext = { surface: 'ui', authority: 'present_user', actionCaller: { kind: 'host' },
    serverId, runtimeAccountId: accountId, actionRequestId: requestId,
    externalActionExecutionAuthorization: authorization } satisfies ActionExecutorContext;
  const host = createHostActionOperationRuntime({ machineId, serverId, resolveAccountId: async () => accountId,
    generateOperationId: () => operationId });
  const runtime = createExternalActionRuntime('global', 'acme.account-mode-operation', undefined,
    undefined, undefined, undefined, undefined, 'safe', undefined, {
      surfaces: ['ui'], placementBindings: [],
      operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' } },
      async run(_input, context) {
        const accept = context.operation?.accept;
        if (accept) {
          accept(launch);
          context.operation?.update({ label: 'Editing' });
          if (accountEncryptionMode) await close.promise;
        }
        return { closed: true };
      },
    });
  const invoke = () => executeContributedAction({ runtimeRegistry: runtime, actionId: 'acme.account-mode-operation/inspect',
    input: {}, approvalContext: actionContext, context: { ...actionContext, observePluginExecution: host.observePluginExecution },
    actionsSettings: { v: 1, actions: {} } });
  try {
    expect(await invoke()).toMatchObject({ matched: true, result: { ok: true,
      result: accountEncryptionMode ? launch : { closed: true } } });
    if (accountEncryptionMode) {
      expect(await invoke()).toMatchObject({ matched: true, result: { ok: true, result: { status: 'accepted', operationId } } });
      expect(host.store.get(scope, operationId)).toMatchObject({ progress: { label: 'Editing' }, state: 'running' });
      expect(JSON.stringify(host.store.get(scope, operationId))).not.toContain(launch.editorUrl);
      expect(host.store.get({ accountId: 'owner', machineId }, operationId)).toBeNull();
    }
  } finally {
    close.resolve();
  }
  expect(await host.runner.waitForTerminal(scope, operationId)).toMatchObject({ state: 'succeeded', result: { closed: true } });
  expect(JSON.stringify(host.store.get(scope, operationId))).not.toContain(launch.editorUrl);
});


it('keeps the original guarded writer open after private App acceptance and through the final save', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'office-operation-'));
  const name = 'document.docx';
  const original = Buffer.from('opened edition');
  const edited = Buffer.from('last words');
  const expectedHash = createHash('sha256').update(original).digest('hex');
  const operationId = 'office-operation';
  const scope = { accountId: 'requester', machineId: 'machine' };
  const host = createHostActionOperationRuntime({ machineId: scope.machineId, serverId: 'home',
    resolveAccountId: async () => scope.accountId, generateOperationId: () => operationId });
  const launched = { editorUrl: 'https://editor.test/private-launch', token: 'test-launch-secret' };
  const close = Promise.withResolvers<void>();
  const checkout: { writer?: NonNullable<Awaited<ReturnType<typeof openLocalWorktreeCheckout>>> } = {};
  let seed: PluginActionsServiceSeed | undefined;
  let invocation: ReturnType<typeof executeContributedAction> | undefined;
  try {
    await writeFile(join(directory, name), original);
    const runtime = createExternalActionRuntime('global', 'acme.office-operation', undefined,
      undefined, undefined, value => { seed = value; }, undefined, 'safe', undefined, {
        surfaces: ['ui'], placementBindings: [],
        operation: { version: 1, visibility: 'activity', progress: 'reported', presentation: { onStart: 'current' } },
        async run(_input, context) {
          const writer = await openLocalWorktreeCheckout({ rootPath: directory, signal: context.signal,
            accessPolicy: OS_USER_FILESYSTEM_ACCESS_POLICY });
          if (!writer) throw new Error('Expected a real guarded writer');
          checkout.writer = writer;
          const acceptance = seed?.finiteOperation?.operationAcceptance;
          if (!acceptance) throw new Error('Expected the host-private acceptance port');
          acceptance.accept(launched);
          await close.promise;
          return { closed: true };
        },
      });
    const context = { surface: 'ui', runtimeAccountId: scope.accountId, serverId: 'home' } satisfies ActionExecutorContext;
    invocation = executeContributedAction({ runtimeRegistry: runtime, actionId: 'acme.office-operation/inspect',
      input: {}, approvalContext: context, context: { ...context, observePluginExecution: host.observePluginExecution },
      actionsSettings: { v: 1, actions: {} } });
    await expect(invocation).resolves.toMatchObject({ matched: true, result: { ok: true, result: launched } });
    const writer = checkout.writer;
    if (!writer) throw new Error('Expected the original writer');
    await expect(writer.replaceFile({ path: name, expectedHash, bytes: edited })).resolves.toMatchObject({ success: true });
    const open = host.store.get(scope, operationId);
    expect(open).toMatchObject({ state: 'running' });
    expect(JSON.stringify(open)).not.toContain(launched.token);
    close.resolve();
    await expect(host.runner.waitForTerminal(scope, operationId)).resolves.toMatchObject({ state: 'succeeded' });
    expect(JSON.stringify(host.store.get(scope, operationId))).not.toContain(launched.token);
    await expect(writer.replaceFile({ path: name, expectedHash, bytes: edited })).rejects.toThrow();
    expect(await readFile(join(directory, name))).toEqual(edited);
  } finally {
    close.resolve();
    await invocation;
    await rm(directory, { recursive: true, force: true });
  }
});
