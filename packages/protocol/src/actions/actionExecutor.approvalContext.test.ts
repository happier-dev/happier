import { installationKeyPairFixture } from '../machines/identity/installationRecipientV1.testkit.js';
import { signExternalActionApprovalInputV1, verifyExternalActionApprovalInputV1 } from './externalActionMachineSignature.js';
import { describe, expect, it } from 'vitest';
import { createActionExecutor } from './actionExecutor.js';
import { createEmptyActionAutomationPortV1 } from './executor/actionAutomationAdmission.testkit.js';
import { createActionExecuteFailureError } from './actionExecutionResult.js';
import { getActionSpec } from './actionSpecs.js';
import { CREW_UPDATE_ACTION_ID_V1 } from '../sessions/crews/crewActionIdsV1.js';
import { buildCrewArtifactHeaderV1, type CrewArtifactV1 } from '../sessions/crews/crewArtifactV1.js';
import { ApprovalRequestV2Schema, type ApprovalRequestV2 } from '../approvals/approvalRequestV1.js';
import { decideApprovalRequestTransition } from '../approvals/approvalRequestTransition.js';
import { describeApprovalActionFields, projectApprovalRequestForPublicRead, resolveApprovalRequestApproveAdmission } from './actionApprovalPresentation.js';
import { ActionsSettingsV1Schema } from './actionSettings.js';
import { ApprovalProfileV1Schema } from './approvalProfiles.js';
import { bindApprovalProfileV1 } from './approvalProfileArtifactV1.js';
import { createProviderActionExecuteV1 } from '../providers/executeProviderActionV1.js';
import { createAccountProviderActionExecuteV1 } from '../providers/connections/accountProviderActionV1.js';
import { createProviderErrorV1 } from '../providers/errors.js';
import { normalizeCustomProviderTemplateV1 } from '../providers/connections/normalizeCustomTemplateV1.js';
import { DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 } from '../providers/connections/connectionRowsV1.js';
import { createPersonalSavedSecretActionExecuteV1 } from '../account/settings/personalSavedSecretActionsV1.js';
import { ApiTokenGrantV1Schema } from '../auth/apiTokenGrant.js';
import type { ActionExecutorContext } from './executor/types.js';

describe('approval captured canonical context', () => {
  it.each([true, false])('summarizes the proposed Crew rows against the requested revision: %s', async revisionMatches => {
    const crewId = 'c0d044df-63f7-453d-9337-a2899949eddb';
    const revision = { headerVersion: 4, bodyVersion: 4 };
    const previous: CrewArtifactV1 = { name: 'Release crew', members: [
      { rowId: 'old', as: 'session', label: 'Scout', job: 'Read logs' },
      { rowId: 'chosen', as: 'subagent', label: 'Reviewer', job: 'Review docs' },
    ] };
    const crew: CrewArtifactV1 = { ...previous, members: [
      { ...previous.members[1]!, job: 'Review changes' },
      { rowId: 'added', as: 'session', label: 'Verifier', job: 'Run checks' },
    ] };
    let stored: ApprovalRequestV2 | undefined;
    const executor = createActionExecutor({
      artifactAction: async ({ actionId, input }) => {
        expect({ actionId, input }).toEqual({ actionId: 'artifact.get', input: { artifactId: crewId } });
        return { artifact: { artifactId: crewId, ownerAccountId: 'account', access: 'admin', publicAudience: 'none',
          header: buildCrewArtifactHeaderV1(previous), body: JSON.stringify(previous),
          revision: revisionMatches ? revision : { headerVersion: 5, bodyVersion: 5 }, seq: 4, createdAt: 1, updatedAt: 4 } };
      },
      approvalsCreate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'crew-approval' };
      },
    });
    const actionId = CREW_UPDATE_ACTION_ID_V1;
    const input = { crewId, crew, expectedRevision: revision };
    const result = await executor.execute(actionId, input, {
      surface: 'mcp', authority: 'account_automation', serverId: 'home', serverIdentityId: 'home',
      runtimeAccountId: 'account', actionCaller: { kind: 'host' }, actionRequestId: 'crew-update-request',
    });
    expect(result).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(stored?.actionArgs).toEqual(input);
    const summary = stored?.preview?.summary;
    if (revisionMatches) {
      expect(stored?.preview?.crewUpdate).toEqual({ name: 'Release crew', changes: [
        { kind: 'changed', name: 'Reviewer' }, { kind: 'new', name: 'Verifier' }, { kind: 'removed', name: 'Scout' },
      ] });
      expect(summary).toEqual(expect.stringContaining('Release crew'));
      expect(summary).toEqual(expect.stringMatching(/Add.*Verifier/));
      expect(summary).toEqual(expect.stringMatching(/Change.*Reviewer/));
      expect(summary).toEqual(expect.stringMatching(/Remove.*Scout/));
      expect(summary).not.toContain(crewId);
    } else {
      expect(stored?.preview?.crewUpdate).toBeUndefined();
      expect(summary).not.toMatch(/Verifier|Reviewer|Scout/);
    }
  });

  it.each([
    { title: 'settles a retryable no-effect Account Provider refusal as a terminal typed failure',
      ref: 'happier:shared-secret:v1:requester-key', code: 'provider_secret_unavailable', reason: 'reference_unavailable' },
    { title: 'settles a historical bare Account Provider reference as a terminal refusal',
      ref: 'requester-key', code: 'provider_secret_missing', reason: 'reference_missing' },
  ] as const)('$title', async ({ ref, code, reason }) => {
    const actionId = 'providers.connections.create_custom';
    const input = {
      action: 'createCustom', connectionId: 'provider', savedSecretId: ref, enable: false,
      template: normalizeCustomProviderTemplateV1({ name: 'Custom', protocol: 'openai-responses',
        baseUrl: 'https://example.com/v1', credentialStyle: 'bearer', catalog: 'manual' }),
    };
    const details = createProviderErrorV1(code, { savedSecretReason: reason });
    const refusal = { ok: false, errorCode: details.code, error: details.code, effectAttempted: false, details } as const;
    let stored: ApprovalRequestV2 | undefined;
    const provider = createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10,
      readCatalog: async () => ({ status: 'ready', revision: 1, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 }),
      readDefinitions: async () => [], writeCatalog: async () => {
        throw createActionExecuteFailureError(refusal);
      },
    });
    const executor = createActionExecutor({
      approvalsCreate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'provider-approval' };
      },
      approvalsGet: async () => structuredClone(stored),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing approval');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        stored = structuredClone(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
      providerActionExecute: provider,
    });
    const account = { runtimeAccountId: 'requester', serverId: 'home', serverIdentityId: 'home', actionCaller: { kind: 'host' } } as const;
    expect(await executor.execute(actionId, input, { ...account, surface: 'cli', authority: 'account_automation',
      actionRequestId: 'provider-request', actionsSettings: ActionsSettingsV1Schema.parse({ v: 1,
        actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } }),
    })).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    const result = await executor.execute('approval.request.decide', { artifactId: 'provider-approval', decision: 'approve' },
      { ...account, surface: 'ui', authority: 'present_user' });
    expect(result).toMatchObject({ ok: true, result: { status: 'failed', execution: { ok: false, errorCode: code } } });
    expect(stored?.status).toBe('failed');
  });

  it.each([
    ['providers.probe', { connectionId: 'provider', machineId: 'machine' }, { status: 'not_supported' }],
    ['secrets.delete', { secretId: 'saved-secret', expectedUpdatedAt: 7 }, { deleted: true }],
  ] as const)('settles a PAT-created %s from the signed Account CLI', async (actionId, input, output) => {
    const accountId = 'account';
    const machineId = 'machine';
    const target = { kind: 'machine', machineId } as const;
    const grant = ApiTokenGrantV1Schema.parse({
      v: 1, actions: { families: [], ids: [actionId] },
      // Naming the Action answers the Account's Ask; the token's own Ask first still requests approval.
      actionPolicy: { [actionId]: { approvalRequiredSurfaces: ['api'] } },
      // Deleting a Saved Secret affects the whole Account, so a token limited to a Machine can't ask for it.
      targets: actionId === 'secrets.delete' ? null : { sessions: [], machines: [machineId] },
      approve: false, origins: [], models: null, permissionModes: null, create: null,
    });
    const credential = { accountId, principalId: accountId, credentialId: '00000000-0000-4000-8000-000000000001', grant };
    const authorization = { v: 1, token: 'home-signed-request', binding: {
      ...credential, serverIdentityId: 'home', machineId, custodianAccountId: accountId, installationId: 'installation',
      actionId, requestId: 'pat-request', requestEnvelopeDigest: 'a'.repeat(43), target,
    } } as const;
    const key = installationKeyPairFixture(new Uint8Array(32).fill(8));
    let stored: ApprovalRequestV2 | null = null;
    const effects: unknown[] = [];
    const recordEffect = (input: unknown, context: ActionExecutorContext) => {
      effects.push({ input, surface: context.surface, authority: context.authority,
        credential: context.externalActionCredential, target: context.externalActionTarget });
    };
    const executor = createActionExecutor({
      actionAutomations: createEmptyActionAutomationPortV1(accountId),
      approvalsCreate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(request);
        return { artifactId: 'pat-approval' };
      },
      approvalsGet: async () => structuredClone(stored),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing approval');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        stored = structuredClone(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async ({ origin, request }) => Boolean(origin.target && verifyExternalActionApprovalInputV1({
        authorizationToken: origin.externalActionExecutionAuthorization?.token ?? '', publicKey: key.publicKey,
        signature: origin.externalActionInputSignature ?? '', actionId: request.actionId, target: origin.target, input: request.actionArgs,
      })),
      providerActionExecute: async (request, context) => {
        recordEffect(request.input, context);
        return { ok: true, result: output };
      },
      personalSavedSecretActionExecute: async request => {
        recordEffect(request.input, request.context);
        return output;
      },
    });
    const account = { runtimeAccountId: accountId, serverId: 'home', serverIdentityId: 'home',
      actionCaller: { kind: 'host' } } as const;
    const pat: ActionExecutorContext = {
      ...account, surface: 'api', authority: 'account_automation', actionRequestId: 'pat-request', machineId,
      externalActionTarget: target, externalActionCredential: credential, externalActionExecutionAuthorization: authorization,
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['api'] } } }),
      signExternalActionApprovalInput: ({ actionId, input, target, authorization }) => signExternalActionApprovalInputV1({
        actionId, input, target, authorizationToken: authorization.token, privateKey: key.secretKey,
      }),
    };
    const pending = await executor.execute(actionId, input, pat);
    expect(pending, JSON.stringify(pending)).toMatchObject({ ok: true, result: { kind: 'approval_request_created' } });
    expect(effects).toEqual([]);
    const decision = await executor.execute('approval.request.decide', { artifactId: 'pat-approval', decision: 'approve' },
      { ...account, surface: 'cli', authority: 'present_user', actionRequestId: 'cli-decision' });
    expect(decision, JSON.stringify(decision)).toMatchObject({ ok: true, result: { status: 'executed', execution: { ok: true } } });
    expect(effects).toEqual([{ input, surface: 'api', authority: 'account_automation', credential, target }]);
  });

  it.each([
    ['secrets.delete', { secretId: 'saved-secret', expectedUpdatedAt: 7 }],
    ['secrets.delete', { secretId: 'saved-secret', expectedUpdatedAt: 8 }],
    ['providers.connections.create_custom', {
      action: 'createCustom', connectionId: 'provider', savedSecretId: 'saved-secret', enable: true,
      template: { v: 1, name: 'Custom', endpointTemplates: [{ id: 'openai', protocol: 'openai',
        baseUrl: 'https://example.com/v1', capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown',
          statefulResponses: 'unknown', reasoningControls: 'unknown' } }], catalog: { source: 'manual', manualModelPolicy: 'allowed' } },
    }],
    ['providers.connections.create_custom', {
      action: 'createCustom', connectionId: 'provider', savedSecretId: null, enable: false,
      template: { v: 1, name: 'Custom', endpointTemplates: [{ id: 'openai', protocol: 'openai',
        baseUrl: 'https://example.com/v1', capabilities: { streaming: 'unknown', toolRoundTrips: 'unknown',
          statefulResponses: 'unknown', reasoningControls: 'unknown' } }], catalog: { source: 'manual', manualModelPolicy: 'allowed' } },
      manualModels: [{ id: 'reviewed-model', name: 'Reviewed model' }],
    }],
    ['providers.defaults.set', { agentTargetKey: 'agent:happier.agent.codex/codex', selection: null }],
    ['providers.defaults.set', { agentTargetKey: 'agent:happier.agent.codex/codex', selection: { v: 1,
      ref: { agentTargetKey: 'agent:happier.agent.codex/codex', providerConnectionId: 'provider', modelId: 'reviewed-model' }, updatedAt: 1 } }],
    ['providers.connections.create_contribution', { action: 'createContribution', connectionId: 'provider',
      contributionKey: 'example.provider/source', displayName: 'Work', savedSecretId: 'saved-secret', enable: true }],
    ['providers.connections.enable_detected', { action: 'enableDetected', connectionId: 'provider', machineId: 'machine',
      candidateId: 'discovery-candidate:v1:candidate', displayName: 'Work', savedSecretId: 'saved-secret' }],
    ['providers.connections.secrets.bind', { action: 'bindSecret', connectionId: 'provider',
      credentialSlotId: 'apiKey', savedSecretId: 'saved-secret', scope: 'account' }],
    ['providers.connections.secrets.bind', { action: 'bindSecret', connectionId: 'provider', machineId: 'machine',
      credentialSlotId: 'apiKey', savedSecretId: null, scope: 'machine' }],
    ['providers.models.manual.remove', { action: 'manualRemove', connectionId: 'provider', modelId: 'model', expectedConnectionRevision: 3 }],
    ['providers.models.visibility.set', { action: 'setVisibility', ref: { scope: 'agent', agentTargetKey: 'agent:codex',
      providerConnectionId: 'provider', modelId: 'model' }, hidden: true }],
    ['providers.models.visibility.reset', { action: 'resetVisibility', scope: { kind: 'connection', connectionId: 'provider' } }],
    ['providers.models.manual.add', { action: 'manualAdd', connectionId: 'provider', expectedConnectionRevision: 3, models: [{ id: 'model', name: 'Model' }] }],
    ['providers.models.visibility.bulk', { action: 'bulkVisibility', changes: [{ ref: { scope: 'allAgents',
      providerConnectionId: 'provider', modelId: 'model' }, hidden: true }] }],
  ] as const)('retains %s operands from creation until the effect', async (actionId, rawInput) => {
    const input = getActionSpec(actionId).inputSchema.parse(rawInput);
    let stored: ApprovalRequestV2 | null = null;
    const effects: unknown[] = [];
    const catalogWrites: unknown[] = [];
    const defaultWrites: unknown[] = [];
    let metadataReads = 0;
    const provider = createProviderActionExecuteV1({ assertCurrent() {},
      account: createAccountProviderActionExecuteV1({ assertCurrent() {}, now: () => 10,
        readCatalog: async () => ({ status: 'ready', revision: 1, catalog: DEFAULT_PROVIDER_CONNECTIONS_CATALOG_V1 }),
        readDefinitions: async () => [], writeCatalog: async input => { catalogWrites.push(input); return { status: 'updated' }; },
      }),
      rpc: async ({ request }) => request.actionId === 'providers.connections.describe' && actionId === 'providers.connections.enable_detected'
        ? { status: 'success', connections: [], available: [], availableTruncated: false, diagnostics: [], diagnosticsTruncated: false,
          discoveryCandidates: [{ v: 1, machineId: 'machine', contributionKey: 'happier.provider.ollama/ollama', providerName: 'Ollama',
            endpointTemplateId: 'native', normalizedEndpointUrl: 'http://127.0.0.1:11434', candidateId: 'discovery-candidate:v1:candidate',
            evidence: { kind: 'attributed_listener' }, ownership: 'adopted', connection: { status: 'requires_named_connection' } }] }
        : { status: 'error', error: { code: 'provider_endpoint_unavailable', retryable: true } },
      setDefault: async input => { defaultWrites.push(input); return { status: 'applied' }; },
    });
    const secret = createPersonalSavedSecretActionExecuteV1({
      list: async () => [], create: async () => { throw new Error('No secret creation'); },
      update: async () => { throw new Error('No secret update'); },
      delete: async args => {
        effects.push(args);
        // A concurrent resource change must not refresh the approved CAS operand.
        if (args.expectedUpdatedAt === 8) throw createActionExecuteFailureError({ ok: false, errorCode: 'currentness_conflict', error: 'currentness_conflict' });
      },
    });
    const executor = createActionExecutor({
      // Only the Artifact store and native effect are replaced. Admission,
      // preparation, decision, transition and replay use their real owners.
      approvalsCreate: async ({ request }) => {
        stored = ApprovalRequestV2Schema.parse(JSON.parse(JSON.stringify(request)));
        return { artifactId: 'context-approval' };
      },
      approvalsGet: async () => structuredClone(stored),
      approvalsUpdate: async ({ request, expectedStatus }) => {
        if (!stored) throw new Error('Missing stored request');
        const next = ApprovalRequestV2Schema.parse(request);
        const transition = decideApprovalRequestTransition(stored, next, { expectedStatus });
        if (!transition.ok) return transition;
        stored = structuredClone(next);
        return { ok: true };
      },
      isApprovalExecutionOriginCurrent: async () => true,
      personalSavedSecretActionExecute: args => secret(args.actionId, args.input),
      providerActionExecute: async (request, context) => {
        if (request.actionId === 'providers.connections.describe') {
          metadataReads++;
          return provider(request, context);
        }
        effects.push(request.input);
        return provider(request, context);
      },
    });
    const context = { surface: 'cli', authority: 'account_automation', actionCaller: { kind: 'host' },
      serverId: 'home', machineId: 'machine', actionRequestId: 'context-request',
      actionsSettings: ActionsSettingsV1Schema.parse({ v: 1, actions: { [actionId]: { approvalRequiredSurfaces: ['cli'] } } }),
    } as const;
    expect(await executor.execute(actionId, input, context)).toMatchObject({ ok: true,
      result: { kind: 'approval_request_created' } });
    const request = ApprovalRequestV2Schema.parse(stored);
    expect(request.actionArgs).toEqual(input);
    if ('savedSecretId' in rawInput) {
      expect(request.preview).toMatchObject({ actionArgs: { savedSecretId: rawInput.savedSecretId } });
    }
    if ('expectedUpdatedAt' in rawInput) {
      expect(request.preview).toMatchObject({ actionArgs: { secretId: rawInput.secretId,
        expectedUpdatedAt: rawInput.expectedUpdatedAt } });
    }
    const presentation = describeApprovalActionFields(request);
    if ('selection' in rawInput) {
      expect(request.preview).toMatchObject({ actionArgs: { selection: rawInput.selection } });
      expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'selection', value: JSON.stringify(rawInput.selection) }));
    }
    if ('manualModels' in rawInput) {
      expect(request.preview).toMatchObject({ actionArgs: { manualModels: rawInput.manualModels } });
      expect(presentation.rows).toContainEqual(expect.objectContaining({ path: 'manualModels', value: JSON.stringify(rawInput.manualModels) }));
    }
    if ('manualModels' in rawInput || 'selection' in rawInput && rawInput.selection !== null) {
      expect(JSON.stringify(projectApprovalRequestForPublicRead(request))).not.toContain('reviewed-model');
    }
    if (actionId !== 'secrets.delete') {
      expect(JSON.stringify(projectApprovalRequestForPublicRead(request))).not.toContain('saved-secret');
    }
    const admission = resolveApprovalRequestApproveAdmission(request);
    expect(admission.status, JSON.stringify(admission)).toBe('available');
    expect(effects).toEqual([]);
    expect(catalogWrites).toEqual([]);
    expect(defaultWrites).toEqual([]);
    const decided = await executor.execute('approval.request.decide', { artifactId: 'context-approval', decision: 'approve' },
      { ...context, surface: 'ui', authority: 'present_user' });
    expect(decided, JSON.stringify(decided)).toMatchObject({ ok: true,
      result: { execution: { executedAtMs: expect.any(Number) } } });
    if (actionId === 'secrets.delete') {
      expect(decided).toMatchObject({ result: rawInput.expectedUpdatedAt === 8
        ? { status: 'failed', execution: { ok: false, errorCode: 'currentness_conflict' } }
        : { status: 'executed', execution: { ok: true } } });
    }
    if ('selection' in rawInput) {
      expect(decided).toMatchObject({ result: { status: 'executed', execution: { ok: true } } });
      expect(defaultWrites).toEqual([input]);
    }
    if ('manualModels' in rawInput) {
      expect(decided).toMatchObject({ result: { status: 'executed', execution: { ok: true } } });
      expect(catalogWrites).toMatchObject([{ expectedRevision: 1, catalog: {
        manualModelsByConnectionId: { provider: rawInput.manualModels },
      } }]);
    }
    expect(effects).toEqual([input]);
    expect(metadataReads).toBe(actionId === 'providers.connections.create_contribution'
      || actionId === 'providers.connections.secrets.bind' || actionId === 'providers.connections.enable_detected' ? 1 : 0);
  });

  it('still reads stored Session approval consents and profiles for non-Review admitted requester policies', async () => {
    let consentReads = 0;
    let profileReads = 0;
    const sessionProfile = ApprovalProfileV1Schema.parse({ id: 'profile-session', name: 'Session', actions: {} });
    const executor = createActionExecutor({
      ...createEmptyActionAutomationPortV1(),
      readSessionApprovalConsents: async () => {
        consentReads++;
        return null;
      },
      readActionApprovalProfileId: async () => ({
        approvalProfileId: 'profile-session',
        approvalProfileTeamOrGroupDerived: false,
      }),
      readApprovalProfile: async id => {
        profileReads++;
        return bindApprovalProfileV1([
          { id: sessionProfile.id, profile: sessionProfile, access: 'owner', revision: { headerVersion: 1, bodyVersion: 1 } },
        ], id);
      },
      providerActionExecute: async () => ({ ok: true, result: { status: 'not_supported' } }),
    });
    const foreignBinding = {
      v: 1, actionId: 'providers.probe', requestId: 'req-probe-1',
      accountId: 'requester-account', custodianAccountId: 'custodian-account',
      targetKind: 'machine', targetId: 'machine-1',
    };
    await executor.execute('providers.probe', { connectionId: 'provider', machineId: 'machine' }, {
      surface: 'mcp',
      serverId: 'home',
      defaultSessionId: 'sess-1',
      actionCaller: { kind: 'session', sessionId: 'sess-1', surface: 'mcp' },
      externalActionExecutionAuthorization: { binding: foreignBinding } as any,
      externalRequesterPolicy: { actionId: 'providers.probe', requestId: 'req-probe-1', settings: ActionsSettingsV1Schema.parse({ v: 1 }) } as any,
    });
    expect(consentReads).toBe(1);
    expect(profileReads).toBe(1);
  });

  it.each([
    { choice: 'allowed', choices: { approvalWaivedSurfaces: { 'workspace.sync.conflict.resolve': ['mcp'] } }, approvalRequired: false, settles: true },
    { choice: 'left as it is', choices: {}, approvalRequired: true, settles: false },
    // Their own computer decides whether they still have to answer, and seals that with the request.
    { choice: 'wants to be asked about, and answered,', choices: { actions: { 'workspace.sync.conflict.resolve': { approvalRequiredSurfaces: ['mcp'] } } },
      approvalRequired: false, settles: true },
    { choice: 'wants to be asked about', choices: { actions: { 'workspace.sync.conflict.resolve': { approvalRequiredSurfaces: ['mcp'] } } },
      approvalRequired: true, settles: false },
    { choice: 'switched off', choices: { actions: { 'workspace.sync.conflict.resolve': { enabled: false } } }, approvalRequired: false, settles: false },
  ])("follows what another person $choice for their tools, though their Account stays closed on this computer", async ({ choices, approvalRequired, settles }) => {
    let settled = 0;
    const input = { strategy: 'use_source' as const, controllerMachineId: 'machine-1', hubWorkspaceRefId: 'alpha', path: 'README.md',
      source: { workspaceRefId: 'alpha', expected: { kind: 'missing' as const } }, targets: [{ workspaceRefId: 'beta', expected: { kind: 'missing' as const } }],
      relationshipIds: ['link'] };
    const executor = createActionExecutor({
      actionAutomations: createEmptyActionAutomationPortV1(),
      // This computer's own choices are its owner's, never this person's.
      readActionsSettings: () => ActionsSettingsV1Schema.parse({ v: 1 }),
      workspaceSyncConflictResolve: async () => { settled++; return { endpoints: [{ workspaceRefId: 'beta', status: 'applied' as const }] }; },
    });
    const result = await executor.execute('workspace.sync.conflict.resolve', input, {
      surface: 'mcp', authority: 'account_automation', actionCaller: { kind: 'host' }, serverId: 'home', serverIdentityId: 'home',
      actionRequestId: 'request', runtimeAccountId: 'requester-account',
      externalActionExecutionAuthorization: { binding: { v: 1, actionId: 'workspace.sync.conflict.resolve', requestId: 'request',
        accountId: 'requester-account', custodianAccountId: 'custodian-account', targetKind: 'machine', targetId: 'machine-1' } } as never,
      externalRequesterPolicy: { actionId: 'workspace.sync.conflict.resolve', requestId: 'request', approvalRequired,
        actionChoices: { settingsVersion: 1, settings: ActionsSettingsV1Schema.parse({ v: 1, ...choices }) } },
    });
    expect({ ok: result.ok, settled }, JSON.stringify(result)).toEqual({ ok: settles, settled: settles ? 1 : 0 });
  });
});
