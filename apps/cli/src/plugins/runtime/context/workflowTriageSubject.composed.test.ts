import { AgentRuntimeJsonValueV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { randomBytes } from 'node:crypto';
import { isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createWorkflowAccountRunActionOwner, ExternalActionExecutionAuthorizationV1Schema,
  type ActionExecutorContext } from '@happier-dev/protocol/actions';
import { accountSettingsParse } from '@happier-dev/protocol';
import { projectWorkflowRequesterConfirmationInputV1, WorkflowRunStartRequestV1Schema }
  from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowRunAccountEncryptionV1 }
  from '../../../../../../packages/protocol/src/workflows/workflowRunDataKeyV1.js';
import { sealOwnResourceDataKeyEnvelopeV1 } from '../../../../../../packages/protocol/src/crypto/encryptedDataKeyEnvelopeV1.js';
import { deriveWorkflowRunQuestionKeyV1 } from '../../../../../../packages/protocol/src/crypto/keyDerivation.js';
import { deriveAccountXWingDraft11PublicKey } from '../../../../../../packages/protocol/src/crypto/xWingDraft11.js';
import { computeContentPublicKeyFingerprint } from '../../../../../../packages/protocol/src/machines/identity/contentPublicKeyFingerprint.js';
import { projectArmedWorkflowLaunchFactsV1 } from '@happier-dev/protocol/automations/automationArmedWorkflowMaterialV1';
import { openWorkflowAcceptedSnapshotStoredEnvelopeV1, parseWorkflowStoredContentEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowStoredContentV1';
import { createTriageSourceV1Fixture } from '@happier-dev/triage-protocol/testing/v1';
import { TriageGetResultV1Schema } from '@happier-dev/triage-protocol/v1';
import axios from 'axios';
import { expect, it, onTestFinished, vi } from 'vitest';
import { createAccountPluginDataStorageHost } from '@/plugins/runtime/context/accountPluginDataStorage';
import { projectPluginAccountCollectionDeclaration } from '@happier-dev/plugin-sdk/collections';
import { normalizePluginAccountCollectionContractV1 } from '@happier-dev/protocol/plugins/data/collectionsV1';
import { CORPUS_ACCOUNT_COLLECTIONS } from '../../../../../../packages/plugins/triage/src/corpus/collections/definitions.js';

import { GITHUB_PLUGIN_ID, GITHUB_CONNECTED_ACCOUNT_PURPOSE } from '../../../../../../packages/plugins/scm-github/src/observations/githubProviderContracts.js';
import { GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1, GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1 } from '../../../../../../packages/plugins/scm-github/src/triage/contribution.js';
import { encodeGithubTriageConfiguration } from '../../../../../../packages/plugins/scm-github/src/triage/configuration.js';
import { getGithubTriageEntry } from '../../../../../../packages/plugins/scm-github/src/triage/operations.js';
import { createStubGithubTransport, GITHUB_TEST_ACCOUNT } from '../../../../../../packages/plugins/scm-github/src/triage/testkit/githubTriage.test-support.js';
import {
  GITHUB_AUTHENTICATED_USER_RESPONSE, GITHUB_ISSUE_RESPONSE, GITHUB_OTHER_REPOSITORY_RESPONSE,
} from '../../../../../../packages/plugins/scm-github/src/triage/__fixtures__/githubResponses.js';
import { CORPUS_SOURCE_INSTANCE_LIFECYCLE } from '../../../../../../packages/plugins/triage/src/corpus/collections/ids.js';
import { toCorpusStoredValue } from '../../../../../../packages/plugins/triage/src/corpus/collections/rowCodec.js';
import { registeredTriageActionHandler } from '../../../../../../packages/plugins/triage/src/sessions/testkit/entrySessionTestkit.test-support.js';
import { TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1, TriageReobserveEntryInputV1Schema, TriageReobserveEntryResultV1Schema } from '../../../../../../packages/plugins/triage/src/actions/reobserveEntryProtocol.js';

it.each(['guest press', 'agent start', 'plain guest', 'missing issue'] as const)(
  'starts a Workflow with the exact Triage subject through Account storage (%s)', async mode => {
  const encrypted = mode === 'guest press' || mode === 'agent start';
  const calls: string[] = [];
  const repository = '/repos/octo-org/example-tools';
  const issue = repository + '/issues/7';
  const http = createStubGithubTransport({
    binding: null,
    respond(request) {
      expect(request.method).toBe('GET');
      const path = new URL(request.url).pathname;
      calls.push(path);
      const ok = (body: unknown) => ({ status: 200, body });
      if (path === '/') return ok({ current_user_url: 'https://api.github.com/user' });
      if (path === '/user') return { ...ok(GITHUB_AUTHENTICATED_USER_RESPONSE), headers: { 'x-oauth-scopes': 'repo' } };
      if (path === '/user/repos' || path === '/orgs/octo-org/repos') return ok([GITHUB_OTHER_REPOSITORY_RESPONSE]);
      if (path === '/search/repositories') return ok({ total_count: 1, items: [GITHUB_OTHER_REPOSITORY_RESPONSE] });
      if (path === repository || path === '/repositories/8815') return ok(GITHUB_OTHER_REPOSITORY_RESPONSE);
      if (path === issue || path === '/repositories/8815/issues/7') {
        return mode === 'missing issue' ? { status: 404, body: { message: 'Not Found' } } : ok(GITHUB_ISSUE_RESPONSE);
      }
      if (path === issue + '/comments' || path === issue + '/timeline' || path === '/user/orgs' || path === '/notifications') return ok([]);
      return { status: 404, body: { message: 'Unknown fixture route' } };
    },
  });
  const source = { pluginId: GITHUB_PLUGIN_ID, localId: GITHUB_TRIAGE_CONTRIBUTION_LOCAL_ID_V1 };
  const fixture = createTriageSourceV1Fixture();
  const token = encodeGithubTriageConfiguration({ v: 1, selection: { kind: 'selected', unitIds: ['octo-org/example-tools'] } });
  if (token === null) throw new Error('GitHub configuration could not encode');
  const configured = {
    ...fixture.configuredInstance,
    instance: { ...fixture.configuredInstance.instance, source },
    binding: { purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT },
    localInstanceKey: 'github.com',
    configuration: { v: 1 as const, token },
  };

  const { sourceInstanceId } = configured.instance;
  const rowId = `a${'0'.repeat(42)}`;
  const value = toCorpusStoredValue({
    instanceTag: rowId,
    sourceQualifiedId: `${source.pluginId}/${source.localId}`,
    lifecycle: CORPUS_SOURCE_INSTANCE_LIFECYCLE.active,
    configuredAtMs: 1,
    configured,
  });
  const accountId = 'guest-account';
  const base = 'https://fixture.home';
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: accountId })).toString('base64url')}.signature`,
    credentialProvenance: 'stored_session' as const, encryption: null };
  const hostMode = encrypted ? 'e2ee' : 'plain';
  const currentness = vi.spyOn(axios, 'get').mockImplementation(async url => {
    expect(new URL(url).pathname).toBe('/v1/account/encryption/currentness');
    calls.push('currentness');
    return { status: 200, data: { mode: hostMode, version: 1, settingsVersion: 1, updatedAt: 1,
      accountScopedWriteV2At: null, signingKeyFingerprint: null, contentKeyFingerprint: null } };
  });
  onTestFinished(() => currentness.mockRestore());
  const readCredentials = vi.fn(async () => { throw new Error('Custodian credentials may not be read'); });
  const host = createAccountPluginDataStorageHost({
    contracts: CORPUS_ACCOUNT_COLLECTIONS.map(definition => normalizePluginAccountCollectionContractV1({
      pluginId: 'happier.triage', contribution: projectPluginAccountCollectionDeclaration(definition.id, definition),
    })),
    readCredentials,
    resolveAccountScopeKey: () => 'friend-scope',
    http: {
      get: async url => { throw new Error(`Unexpected Home GET ${url}`); },
      post: async (url, body) => {
        expect(new URL(url).pathname).toBe('/v1/plugins/data/get');
        expect(JSON.parse(String(body))).toMatchObject({ rowId, pluginId: 'happier.triage' });
        calls.push('source-row');
        return { status: 200, data: { absenceEpoch: 0, row: { rowId, revision: 1,
          projection: { sourceQualifiedId: value.sourceQualifiedId, lifecycle: value.lifecycle, configuredAtMs: 1 },
          content: { t: 'plain', v: { configured: value.configured } } } } };
      },
    },
  });
  const signal = new AbortController().signal;
  const account = host.bind({ pluginId: 'happier.triage', occurrenceId: 'fixture', signal, isOccurrenceCurrent: () => true,
    requester: { accountId, sessionAccount: {
      credentials, serverHttpBaseUrl: base, isCurrent: async () => true,
      machineAdmission: { actorAccountId: accountId, custodianAccountId: 'friend-account', role: 'use' },
      readSnapshot: () => null, subscribeAccountSettings: () => () => {},
      replaceAccountSettings: async () => false, commitProfileCatalog: async () => false,
      commitApprovalProfileCatalog: async () => false, commitNotificationChannelCatalog: async () => false,
    } },
  });
  if (!account) throw new Error('Expected requester Account Data binding');
  const get = {};
  const connectedAccounts = http.context.services.connectedAccounts;
  const providerContext = { ...http.context, invokedAtMs: 1_767_000_000_000, services: {
    ...http.context.services,
    connectedAccounts: {
      ...connectedAccounts,
      async materializeListedAccount(...args: Parameters<typeof connectedAccounts.materializeListedAccount>) {
        const [request] = args;
        calls.push('credential');
        expect(request).toMatchObject({
          purpose: GITHUB_CONNECTED_ACCOUNT_PURPOSE, account: GITHUB_TEST_ACCOUNT,
          materialization: { kind: 'httpHeaders', origin: 'https://api.github.com' },
        });
        return connectedAccounts.materializeListedAccount(...args);
      },
    },
  } };
  const context = {
    surface: 'cli', requestId: 'e1f05e89-a736-59b8-8d2f-2f104a225793', signal,
    services: {
      storage: { account },
      targetedContributions: { observeForSelf: () => ({
        readCurrent: async () => ({ contributions: [{
          contributor: { pluginId: source.pluginId, contributionId: source.localId },
          descriptor: GITHUB_TRIAGE_SOURCE_DESCRIPTOR_V1, operations: { get },
        }] }), dispose: () => {},
      }) },
      actions: { executeAdmittedTargetedOperation: async (operation: unknown, input: unknown) => {
        expect(operation).toBe(get);
        calls.push('github-get');
        const result = TriageGetResultV1Schema.parse(AgentRuntimeJsonValueV1Schema.parse(await getGithubTriageEntry(input, providerContext)));
        if (result.kind === 'unresolved') calls.push(result.failure.code);
        return result;
      } },
    },
  } as unknown as PluginInvocationContext;
  const handler = registeredTriageActionHandler(TRIAGE_REOBSERVE_ENTRY_ACTION_LOCAL_ID_V1);
  // Capture the exact entry reference and routing locator from the genuine provider GET fixture.
  const examinedRef = { source, kindId: 'issue', collisionScope: 'github:8815', entryId: '7' };
  const getInput = TriageReobserveEntryInputV1Schema.parse({
    v: 1, entryRef: examinedRef, sourceInstanceId, sourceInstanceRowId: rowId,
    lastKnownLocator: { v: 1, webUrl: 'https://github.com/octo-org/example-tools/issues/7',
      routingToken: 'octo-org/example-tools' },
  });
  const runId = 'c0bf104e-a7f3-490e-ab44-e92f352e9531';
  const serverIdentityId = 'srv_00000000-0000-4000-8000-000000000001';
  const custodianAccountId = 'friend-account';
  const target = { kind: 'machine' as const, machineId: 'friend-machine' };
  const actionId = 'workflow.run.start' as const;
  const { v: _version, ...subject } = getInput;
  const start = WorkflowRunStartRequestV1Schema.parse({ runId, subject, source: { kind: 'inline', definition: {
    version: 1,
    defaults: { agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.test', localId: 'test' } } },
    blocks: ['work'],
  } } });
  const binding = { accountId, custodianAccountId, accountEncryptionMode: hostMode, serverIdentityId, actionId,
    requestId: 'start-on-friend-computer', target, machineId: target.machineId, installationId: 'friend-installation',
    requestEnvelopeDigest: 'a'.repeat(43) };
  const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'admitted-start', binding: {
    ...binding,
    authentication: { kind: 'account', tokenEpoch: 0 },
    ...(mode === 'guest press' ? { fullRequesterStart: true, workflowRequesterConfirmation: {
      ...projectWorkflowRequesterConfirmationInputV1(binding, start),
      requesterDisclosure: { custodianAccountId, effectiveAccessClass: 'full' },
    } } : {}),
  } });
  const runDataKey = randomBytes(32);
  const contentRoot = randomBytes(32);
  const recipientKey = encrypted ? await deriveAccountXWingDraft11PublicKey(contentRoot) : null;
  const ownerWriteRecipient = recipientKey ? {
    kind: 'other' as const,
    publicKey: Buffer.from(recipientKey).toString('base64'),
    bindingFingerprint: computeContentPublicKeyFingerprint(recipientKey),
  } : undefined;
  const witness = encrypted ? { mode: 'e2ee' as const, version: 1, contentKeyFingerprint: 'a'.repeat(64) }
    : { mode: 'plain' as const, version: 1, contentKeyFingerprint: null };
  const encryption: WorkflowRunAccountEncryptionV1 = witness.mode === 'e2ee'
    ? { kind: 'available', witness, heldRun: { runId, birth: {
      runDataKey: Buffer.from(runDataKey).toString('base64'),
      dataEncryptionKey: Buffer.from(sealOwnResourceDataKeyEnvelopeV1({ purpose: 'workflow-run', contentRoot,
        dataKey: runDataKey, randomBytes })).toString('base64'),
      questionKey: Buffer.from(deriveWorkflowRunQuestionKeyV1(contentRoot, { homeId: serverIdentityId, runId })).toString('base64'),
      launchFacts: projectArmedWorkflowLaunchFactsV1(accountSettingsParse({})),
    } } } : { kind: 'available', witness };
  const stored = vi.fn();
  const workflow = createWorkflowAccountRunActionOwner({
    resolveAccountId: async () => accountId, resolveEncryption: async () => encryption, randomBytes,
    storage: { execute: async operation => {
      if (operation.operation === 'get') {
        if (!operation.prepareAdmission) throw Object.assign(new Error('run_not_found'), { code: 'run_not_found' });
        return { run: null, keyCensus: { runId, ownerAccountId: accountId, visibleTeamId: null,
          access: 'owner', encryptionMode: hostMode, ownerAccountCurrentness: witness,
          dataEncryptionKey: null, callerDataEncryptionKey: null, recipients: [], ownerWriteRecipient } };
      }
      if (operation.operation !== 'admit') throw new Error(`Unexpected Run storage operation ${operation.operation}`);
      stored(operation.acceptedEnvelope);
      return { kind: 'created', run: { id: runId, machineId: target.machineId, sourceArtifactId: null,
        ownerAccountId: accountId, visibleTeamId: null, origin: { kind: 'direct' }, state: 'queued',
        workflowCustodyState: 'pending', originDeliveryAckRevision: null, revision: 0, finishedAt: null,
        attentionSeenFailureAt: null, failureUnseen: false, invocationAttentionRequired: false, attentionRequired: false,
        availability: { pause: true, resumeBoundary: false, restoreWorkspace: false, cancel: true,
          inspectExecution: false, disabledReasons: [] },
        createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z' } };
    } },
    definitions: { get: async () => { throw new Error('An inline Workflow has no saved definition'); } },
    normalizeAbsolutePath: path => path,
    resolveMaterializationContext: async () => ({ effects: { resolveTargetAvailability: async () => true } }),
    prepareWorkspace: async ({ projectTarget: { machineId, directory } }) =>
      ({ ok: true, workspaceTarget: { project: { machineId, directory, checkoutRootPath: directory } } }),
  });
  const executeOrdinaryChildAction: NonNullable<ActionExecutorContext['executeOrdinaryChildAction']> = async (_id, request) => {
    try {
      // Supply the normal cross-process result envelope around the registered handler.
      const result = await handler(TriageReobserveEntryInputV1Schema.parse(request.input), context);
      return { ok: true, result: TriageReobserveEntryResultV1Schema.parse(result) };
    } catch (error) {
      if (!isPluginError(error)) throw error;
      return { ok: false, errorCode: error.code, error: error.message };
    }
  };
  const execute = workflow.execute({ actionId, input: start, context: {
    surface: mode === 'agent start' ? 'agent' : 'ui', authority: mode === 'agent start' ? 'account_automation' : 'present_user',
    callerPermissionMode: 'default', actionCaller: { kind: 'host' }, serverIdentityId,
    externalActionExecutionAuthorization: authorization,
    externalActionTarget: { ...target, project: { machineId: target.machineId, directory: '/repo' } },
    executeOrdinaryChildAction,
  } });
  if (mode === 'agent start') {
    await expect(execute).rejects.toMatchObject({ code: 'requester_account_material_unavailable' });
  } else if (mode === 'missing issue') {
    await expect(execute).rejects.toMatchObject({ code: 'source_unavailable' });
  } else {
    await expect(execute).resolves.toMatchObject({ admission: 'created' });
    const envelope = parseWorkflowStoredContentEnvelopeV1(String(stored.mock.calls[0]?.[0]));
    expect(openWorkflowAcceptedSnapshotStoredEnvelopeV1({
      ...(encrypted ? { mode: 'e2ee' as const, runDataKey } : { mode: 'plain' as const }),
      binding: { v: 1, purpose: 'accepted_snapshot', accountId, runId }, envelope,
    })).toMatchObject({ kind: 'available', content: { subject: examinedRef } });
  }
  expect(readCredentials).not.toHaveBeenCalled();
  if (encrypted) {
    expect(calls).toEqual(['currentness']);
    // A later explicit read still goes through Triage and returns the original actionable refusal.
    await expect(handler(getInput, context)).rejects.toMatchObject({ code: 'requester_account_material_unavailable',
      message: "This is saved encrypted in your Account, and your encryption key isn't on this computer." });
  } else {
    expect(calls).toEqual(expect.arrayContaining(['source-row', 'github-get', 'credential', issue]));
  }
  if (mode === 'agent start' || mode === 'missing issue') expect(stored).not.toHaveBeenCalled();
});
