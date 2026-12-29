import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createActionExecuteFailureError } from '@happier-dev/protocol/actions/actionExecutionResult';
import { createActionExecutor, type ActionExecutorDeps } from '@happier-dev/protocol/actions/actionExecutor';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { SESSION_LIST_ACTION_ID_V1, WORKFLOW_RUN_START_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { UiActionDispatchResultV1Schema } from '@happier-dev/protocol/actions/clientDispatchV1';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { serializeVoiceActionExecuteResult } from '@/voice/tools/voiceActionResult';
import { projectSessionActivityCompatibilityV1 } from '@happier-dev/protocol/sessions/awareness/action';
import { MACHINE_RPC_TIMEOUT_ERROR_CODE } from '@happier-dev/protocol/rpcErrors';
import { NO_TEAM_CAPABILITIES_V1 } from '@happier-dev/protocol/teams/capabilities';
import { resolveMachineAgentTeamCredentialDemandV1, resolveTeamAdmissionProjectionV1,
  TeamCredentialResourceDiscoverInputV1Schema, TeamCredentialResourceDiscoveryPageV1Schema, TeamsPageV1Schema } from '@happier-dev/protocol/teams';
import { matchesTeamCredentialProviderApplicationV1 } from '@happier-dev/protocol/teams/credentials/providerModelCatalogV1';
import { BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS, BUNDLED_CANONICAL_AGENT_DECLARATIONS } from '@/agents/registry/generatedBundledPluginEntries';
import { createProviderModelProjectionFixture, createProviderModelProjectionGroupFixture } from '@/dev/testkit/harness/providerSettingsHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';

import {
  compactVoiceToolResultForProvider,
  redactVoiceToolResultForProvider,
  redactVoiceActionExecutionResultForProvider,
  redactVoiceToolResultValue,
} from './redactVoiceToolResult';

const SHARE_ALL = { shareFilePaths: true, shareSessionSummary: true, sharePermissionRequests: true } as const;

function makeVoiceTeamLookupFixture(mode: 'returned' | 'thrown' | 'partial', includeOrdinary = true, beforeHome?: () => Promise<void>) {
  const agent = BUNDLED_CANONICAL_AGENT_DECLARATIONS.codex;
  if (!agent) throw new Error('Missing built-in Codex declaration');
  const provider = Object.values(BUNDLED_ACCOUNT_PROVIDER_DECLARATIONS).find(
    row => row.contributionKey === 'happier.provider.cliproxyapi/cliproxyapi',
  );
  if (!provider) throw new Error('Missing built-in CLIProxyAPI declaration');
  const agentTargetKey = 'agent:happier.agent.codex/codex';
  const projection = PluginProjectionV2Schema.parse({ v: 2, generation: 1,
    agentsById: { codex: { id: 'codex', identity: agent.identity, providerRequirements: agent.providerRequirements } },
    familiesById: { providers: { family: 'providers', entriesById: {
      [provider.contributionKey]: { id: provider.contributionKey, pluginId: 'happier.provider.cliproxyapi',
        sourceKind: 'path', provenance: provider.provenance, definition: provider.definition },
    } } },
  });
  const application = resolveMachineAgentTeamCredentialDemandV1(projection, agentTargetKey).applications
    .find(candidate => 'implementationIdentity' in candidate);
  if (!application) throw new Error('Missing built-in Codex broker application');
  const personal = { agentTargetKey, providerConnectionId: 'pc_a', modelId: 'personal-model' };
  const providerProjection = createProviderModelProjectionFixture({ agentTargetKey, groups: includeOrdinary
    ? [createProviderModelProjectionGroupFixture({ rows: [{ ref: personal, descriptor: { id: personal.modelId, name: 'Personal Model' },
      sources: { manual: false, static: true, probe: false }, confidence: 'verified_static',
      compatibility: { result: { status: 'verified', selectedProtocol: 'openai-responses',
        evidence: { sourceUrls: ['https://provider.test/evidence'], verifiedAt: '2026-12-14' } },
      compatibilityFingerprint: 'compatibility:v1:voice-test', confirmed: true },
      endpointHealth: 'available', catalog: { stale: false }, loadState: 'unknown', visibility: 'visible',
    }] })] : [] });
  const teamId = 'team-1';
  const resourceId = 'resource-1';
  const modelId = 'team-model';
  const resourcePage = TeamCredentialResourceDiscoveryPageV1Schema.parse({ resources: [{
    id: resourceId, teamId, displayName: { content: { t: 'plain', v: 'Team account' }, recipientEnvelope: null }, resourceRevision: 1,
    sourceOwnerDisplayName: 'Ada', readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
    directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed', connectedServiceSelections: [],
    sourcePresentation: { kind: 'provider', provider: { identity: application.implementationIdentity, definitionRevision: 1 } },
    providerModels: [{ selection: { kind: 'team_credential_provider_model', teamId, resourceId, expectedResourceRevision: 1,
      deliveryMode: 'brokered', agentTargetKey, modelId }, descriptor: { id: modelId, name: 'Team Model' },
      application, sourceRevision: 'source-1', availability: 'available' }],
  }], nextCursor: null, failures: [] });
  const teamPage = TeamsPageV1Schema.parse({ items: [{ id: teamId, name: 'Team', description: null, logo: null,
    archivedAt: null, recovery: null, viewerRole: 'member', capabilities: NO_TEAM_CAPABILITIES_V1,
    counts: null, admission: resolveTeamAdmissionProjectionV1(),
    policy: { v: 1, sessionCreationPolicy: 'private_default', externalSharingPolicy: 'allowed',
      defaultSessionHistoryAccess: 'from_membership', admissionMode: 'invite_only', authenticationPolicy: null },
  }], nextCursor: null });
  const homeDomainAction = vi.fn<NonNullable<ActionExecutorDeps['homeDomainAction']>>(async ({ actionId, input }) => {
    await beforeHome?.();
    if (mode === 'thrown') throw createActionExecuteFailureError(TEAM_LOOKUP_REFUSAL);
    if (actionId === 'teams.list') return teamPage;
    const query = TeamCredentialResourceDiscoverInputV1Schema.parse(input);
    if (mode === 'partial' && query.cursor) return TEAM_LOOKUP_REFUSAL;
    const nextCursor = mode === 'partial' ? 'next-team-page' : null;
    const pageFor = (requested?: typeof query.application) => ({
      resources: requested && matchesTeamCredentialProviderApplicationV1(requested, application) ? resourcePage.resources : [],
      nextCursor,
    });
    return { ...pageFor(query.application), failures: [],
      ...(query.applications ? { applicationPages: query.applications.map(pageFor) } : {}),
    };
  });
  const providerActionExecute = vi.fn<NonNullable<ActionExecutorDeps['providerActionExecute']>>(async ({ input }) => {
    if (mode !== 'partial') return TEAM_LOOKUP_REFUSAL;
    const qualifiedResources = input && 'teamCredentialResources' in input ? input.teamCredentialResources : undefined;
    return { ok: true, result: { status: 'success', agentTargetKey, groups: [], teamCredentialResources: qualifiedResources } };
  });
  const spawn = vi.fn<NonNullable<ActionExecutorDeps['sessionSpawnNew']>>(async () => ({
    type: 'pending', retryWithSameCreationKey: true, outcome: 'accepted',
  }));
  const executor = createActionExecutor({ sessionSpawnNew: spawn,
    resolveSessionSpawnAgentInventorySelection: async () => ({ agentId: 'codex', backendTargetKey: agentTargetKey }),
    agentsModelsList: async () => ({ items: includeOrdinary ? [{ id: 'native-model', label: 'Native Model' }] : [],
      source: 'dynamic', providerProjection }),
    machinePluginProjectionRead: async () => projection, homeDomainAction, providerActionExecute,
  });
  const input = { agentTarget: { kind: 'agent', identity: agent.identity }, executionTarget: { serverId: 'home', machineId: 'machine' },
    directory: { kind: 'managed' }, initialInput: { text: 'Write the requested file.' } } as const;
  const context = { surface: 'voice', authority: 'present_user', serverId: 'home', actionRequestId: 'voice-team-model' } as const;
  return { executor, spawn, input, context, agentTargetKey, personal, homeDomainAction, providerActionExecute };
}

const TEAM_LOOKUP_REFUSAL = { ok: false, errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE, error: 'PRIVATE TEAM DIAGNOSTIC',
  details: { teamId: 'private-team' } } as const;

describe('redactVoiceToolResultValue', () => {
  it('delivers only the closed Voice attempt failure and recovery kinds to the provider', () => {
    const action = getActionSpec('ui.voice_global.conversations.open');
    const toolName = action.bindings!.mcpToolName!;
    const vendorProse = 'Vendor denied ada@example.com access to /home/ada/private/project';
    const result = {
      status: 'completed',
      voice: {
        status: 'error',
        presentation: {
          failureKind: 'provider_error',
          attemptId: 'attempt-1',
          surfaceState: 'error',
          live: false,
          canStart: true,
          failureTitle: vendorProse,
          futureDiagnosticText: vendorProse,
          failureMessage: vendorProse,
          recovery: { action: 'retry', label: 'Retry', icon: 'arrow-clockwise', runtimeTarget: null },
        },
      },
    };
    const expected = {
      status: 'completed',
      voice: {
        status: 'error',
        presentation: {
          attemptId: 'attempt-1', surfaceState: 'error', live: false, canStart: true,
          failureKind: 'provider_error', recovery: { action: 'retry' },
        },
      },
    };
    expect(redactVoiceToolResultForProvider(action.id, result, SHARE_ALL)).toEqual(expected);
    expect(redactVoiceActionExecutionResultForProvider(toolName, { ok: true, result }, {
      ...SHARE_ALL, shareFilePaths: false,
    })).toEqual({ ok: true, result: expected });
    expect(result.voice.presentation.failureMessage).toBe(vendorProse);
  });

  it.each([
    { ok: false, toolName: 'workflow_run_start', errorCode: 'target_unavailable', error: 'target_unavailable',
      failureCause: { phase: 'workflow.run.start', errorCode: 'target_unavailable', errorClass: 'Error', httpStatus: null },
      details: { code: 'target_unavailable', reason: 'workspace_unavailable' } },
    { ok: false, toolName: 'memoryRemember', errorCode: 'action_disabled', error: 'action_disabled',
      failureCause: { phase: 'dispatch', errorCode: null, errorClass: 'Error', httpStatus: null } },
    { ok: false, toolName: 'workflow_run_start', errorCode: 'approval_result_held', error: 'approval_result_held' },
    { ok: true, toolName: 'memorySearch', result: { hits: [] } },
    // A skipped enabled check stays visible to the person (02-action-triggers.md R17/R24 Skip notice).
    { ok: true, toolName: 'connected_services_authentication_begin_connect', result: { status: 'awaitingOAuth', attemptId: 'attempt' },
      automationNotices: [{ code: 'action_automation_skipped', reason: 'machineRequired', automationId: 'automation', triggerId: 'trigger', workflowId: 'workflow' }] },
  ])('keeps the reverse Voice receipt parseable ($errorCode)', ({ toolName, ...receipt }) => {
    expect(UiActionDispatchResultV1Schema.safeParse({ v: 1, execution: receipt }).success).toBe(true);
    const execution = redactVoiceActionExecutionResultForProvider(toolName,
      { ...receipt, voiceApprovalGuidance: undefined }, SHARE_ALL);
    expect(UiActionDispatchResultV1Schema.parse({ v: 1, execution }).execution).toEqual(receipt);
  });

  it('asks the person for the missing Workflow choice before retrying the refused Action', () => {
    const action = getActionSpec(WORKFLOW_RUN_START_ACTION_ID_V1);
    const toolName = action.bindings!.voiceClientToolName!;
    const choice = 'Choose a value for the required Workflow input "reviewers".';
    const receipt = {
      ok: false as const, errorCode: 'invalid_input', error: choice, effectAttempted: false,
      details: { issues: [{ code: 'missing_reference', path: '/inputs/reviewers', message: choice, severity: 'error' }] },
    };
    const prefs = { ...SHARE_ALL, shareFilePaths: false };
    const execution = redactVoiceActionExecutionResultForProvider(toolName, receipt, prefs);

    expect(UiActionDispatchResultV1Schema.parse({ v: 1, execution }).execution).toMatchObject({
      ok: false, errorCode: 'invalid_input', effectAttempted: false, error: expect.stringContaining(choice),
      details: { issues: [{ code: 'missing_reference', path: '<path_redacted>' }] },
    });
    expect(execution).toMatchObject({
      error: expect.stringMatching(/ask the person.*wait.*before.*tool call/i),
    });
    expect(redactVoiceToolResultForProvider(action.id, { ...receipt, error: undefined, errorMessage: 'invalid_input' }, prefs))
      .toMatchObject({ errorCode: 'invalid_input', errorMessage: expect.stringMatching(/reviewers.*ask the person.*wait.*before.*tool call/i) });
  });

  it('tells the model how to proceed when the bound Session has Memory turned off', () => {
    const action = getActionSpec('memory.remember');
    const receipt = { ok: false, errorCode: 'action_disabled', error: 'action_disabled',
      details: { reason: 'session_memory_off' } };
    const execution = redactVoiceActionExecutionResultForProvider(action.bindings!.voiceClientToolName!, receipt, SHARE_ALL);
    expect(execution).toMatchObject({
      ...receipt,
      error: expect.stringMatching(/Memory is off.*tell the person.*do not retry/i),
    });
  });

  it('delivers only closed approval guidance in the provider Action result', () => {
    const result = { request: { status: 'open', summary: 'Setting change', actionArgs: { private: 'raw input' } } };
    const redact = (voiceApprovalGuidance: unknown, sharePermissionRequests = true) =>
      redactVoiceActionExecutionResultForProvider('approval_request_get', { ok: true, result, voiceApprovalGuidance },
        { ...SHARE_ALL, sharePermissionRequests });
    const expected = { request: { status: 'open', summary: 'Setting change' } };
    expect(UiActionDispatchResultV1Schema.parse({ v: 1, execution: redact('tap_required') }).execution)
      .toEqual({ ok: true, result: { ...expected, voiceApprovalGuidance: 'tap_required' } });
    expect(redact({ value: 'private preference payload' })).toEqual({ ok: true, result: expected });
    expect(redact('tap_required', false)).toMatchObject({ ok: false, errorCode: 'privacy_disabled' });
  });

  it.each([true, false])('retains the canonical Action envelope around bounded mounted settlement (ok=%s)', ok => {
    const toolName = getActionSpec('action.invoke').bindings!.voiceClientToolName!;
    const result = ok ? { ok: true, result: { privatePayload: 'PRIVATE_RESULT' } }
      : { ok: false, errorCode: 'invalid_parameters', error: 'PRIVATE_ERROR', details: { privatePayload: 'PRIVATE_RESULT' } };
    const execution = redactVoiceActionExecutionResultForProvider(toolName, result, SHARE_ALL);
    expect(UiActionDispatchResultV1Schema.parse({ v: 1, execution }).execution).toEqual(ok
      ? { ok: true, result: { ok: true } }
      : { ok: false, errorCode: 'invalid_parameters', error: 'invalid_parameters' });
  });
  it.each(['approval_request_list', 'approval_request_get', 'approval.request.list', 'approval.request.get'])(
    'withholds Account request details from %s when request sharing is off', toolName => {
      const request = { ok: true, items: [{ artifactId: 'own-request', summary: 'PRIVATE REQUEST', actionId: 'settings.set' }] };
      expect(redactVoiceToolResultForProvider(toolName, request, { ...SHARE_ALL, sharePermissionRequests: false }))
        .toMatchObject({ ok: false, errorCode: 'privacy_disabled' });
      expect(redactVoiceToolResultForProvider(toolName, request, SHARE_ALL)).toEqual(request);
    },
  );
  it('projects inventory labels without descriptions, refs or connection details', () => {
    const result = redactVoiceToolResultForProvider('listAgentModels', {
      items: [{ modelId: 'model', label: 'Model', providerConnectionId: 'private-connection', providerName: 'Private name', description: 'Private description' }],
      hasMore: true, nextCursor: 'private-model-cursor', totalCount: 12,
    }, { ...SHARE_ALL, shareSessionSummary: false, shareDeviceInventory: true });
    expect(result).toEqual({ items: [{ label: 'Model' }], hasMore: true, totalCount: 12 });
    // Inventory permission is not permission to disclose a Session summary
    // nested in another inventory-family Action's result.
    expect(redactVoiceToolResultForProvider('projects.open', { session: { id: 's1', title: 'PRIVATE SESSION' } }, {
      ...SHARE_ALL, shareSessionSummary: false, shareDeviceInventory: true,
    })).toEqual({ session: { id: 's1' } });
  });

  it.each(['provider_model_ambiguous', 'provider_model_not_found'])(
    'shares only permitted spawn labels for %s', errorCode => {
      const team = (resourceId: string) => ({ source: 'team_resource', teamId: 'private-team', resourceId,
        expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey: 'agent:codex', modelId: 'private-team-model' });
      const personal = { agentTargetKey: 'agent:codex', providerConnectionId: 'private-personal-id', modelId: 'private-personal-model' };
      const failure = { ok: false as const, errorCode, error: errorCode, details: {
        candidates: [
          { value: team('secret-resource-1'), label: 'Shared Model', description: 'Private Team credential name' },
          { value: team('secret-resource-2'), label: 'Shared Model', description: 'Other Team credential name' },
          { value: personal, label: 'Shared Model', description: 'Private Personal connection name' },
          { value: 'native-opaque-id', label: 'Another Model' },
          { value: 'slash-model-id', label: 'src/private.json' },
        ],
        session: { title: 'PRIVATE TITLE' },
      } };
      const prefs = { ...SHARE_ALL, shareSessionSummary: false, shareDeviceInventory: true, shareFilePaths: false };
      for (const canonicalResult of [false, true]) {
        const redact = canonicalResult ? redactVoiceActionExecutionResultForProvider : redactVoiceToolResultForProvider;
        const result: unknown = JSON.parse(serializeVoiceActionExecuteResult('session.spawn_new', failure, { canonicalResult }));
        const projected = redact('spawnSession', result, prefs);
        expect(projected).toEqual({ ok: false, errorCode, error: errorCode, details: {
          candidates: [{ label: 'Shared Model Team', needsModelPicker: true }, { label: 'Shared Model Personal' }, { label: 'Another Model' }],
        } });
        const retained = redact('spawnSession', result, { ...prefs, shareFilePaths: true });
        expect(retained).toMatchObject({ details: {
          candidates: expect.arrayContaining([{ label: 'src/private.json' }]),
        } });
        // Local effect custody projects on settlement and again before provider delivery.
        expect(redact('spawnSession', retained, prefs)).toEqual(projected);
        for (const shareDeviceInventory of [false, undefined, 'true']) {
          expect(Reflect.apply(redact, undefined, ['spawnSession', result, { ...prefs, shareDeviceInventory }]))
            .toMatchObject({ errorCode, details: { candidates: [] } });
        }
      }
    },
  );

  it.each(['returned', 'thrown'] as const)('carries only the Team catalog limitation on an actual Voice name miss (%s)', async (mode) => {
    const { executor, spawn, input, context, agentTargetKey, personal, homeDomainAction, providerActionExecute } = makeVoiceTeamLookupFixture(mode);
    const listed = await executor.execute('action.options.resolve', {
      actionId: 'session.spawn_new', fieldPath: 'modelSelection', draftInput: input,
    }, context);
    expect(listed).toMatchObject({ ok: true, result: { options: [
      { label: 'Native Model', value: 'native-model' }, { label: 'Personal Model', value: personal },
    ] } });
    expect(listed).not.toHaveProperty('result.teamCatalogReason');
    const lookupBoundary = mode === 'returned' ? providerActionExecute : homeDomainAction;
    expect(lookupBoundary).toHaveBeenCalledTimes(1);

    for (const [spokenModelName, ref] of [
      ['Native Model', { agentTargetKey, providerConnectionId: null, modelId: 'native-model' }],
      ['Personal Model', personal],
    ] as const) {
      expect(await executor.execute('session.spawn_new', { ...input, spokenModelName },
        { ...context, actionRequestId: `voice-selection-${ref.modelId}` })).toMatchObject({ ok: true });
      expect(spawn.mock.lastCall?.[0].admittedInput).toMatchObject({ modelSelection: { ref } });
    }
    const miss = await executor.execute('session.spawn_new', { ...input, spokenModelName: 'Unresolved Team model' }, context);
    expect(miss).toMatchObject({ ok: false, errorCode: 'provider_model_not_found', details: { teamCatalogReason: 'unavailable' } });
    expect(spawn).toHaveBeenCalledTimes(2);
    expect(lookupBoundary).toHaveBeenCalledTimes(4);
    expect(await executor.execute('action.options.resolve', { actionId: 'session.spawn_new', fieldPath: 'modelSelection',
      draftInput: input, query: 'Unresolved Team model' }, context)).toMatchObject({
      ok: false, errorCode: 'provider_model_not_found', details: { teamCatalogReason: 'unavailable' },
    });
    for (const canonicalResult of [false, true]) {
      const redact = canonicalResult ? redactVoiceActionExecutionResultForProvider : redactVoiceToolResultForProvider;
      const result: unknown = JSON.parse(serializeVoiceActionExecuteResult('session.spawn_new', miss, { canonicalResult }));
      const visible = redact('spawnSession', result, { ...SHARE_ALL, shareDeviceInventory: true });
      expect(visible).toMatchObject({ ok: false, errorCode: 'provider_model_not_found', error: 'provider_model_not_found', details: {
        candidates: [{ label: 'Native Model' }, { label: 'Personal Model' }], teamCatalogReason: 'unavailable',
        teamCatalogFailureCause: { errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE },
      } });
      expect(JSON.stringify(visible)).not.toContain('PRIVATE TEAM DIAGNOSTIC');
      expect(redact('spawnSession', result, { ...SHARE_ALL, shareDeviceInventory: false })).toEqual({
        ok: false, errorCode: 'provider_model_not_found', error: 'provider_model_not_found', details: { candidates: [] },
      });
      if (!miss.ok) {
        const unknownReason = { ...miss, details: { candidates: [{ label: 'Native Model' }], teamCatalogReason: 'private-diagnostic' } };
        const invalid: unknown = JSON.parse(serializeVoiceActionExecuteResult('session.spawn_new', unknownReason, { canonicalResult }));
        expect(redact('spawnSession', invalid, { ...SHARE_ALL, shareDeviceInventory: true }))
          .not.toHaveProperty('details.teamCatalogReason');
      }
    }
  });

  it('keeps the qualified first Team page and discloses an incomplete catalog on a Voice name miss', async () => {
    const { executor, spawn, input, context } = makeVoiceTeamLookupFixture('partial', false);
    const options = { actionId: 'session.spawn_new', fieldPath: 'modelSelection', draftInput: input };
    const listed = await executor.execute('action.options.resolve', options, context);
    expect(listed).toMatchObject({ ok: true, result: {
      options: [expect.objectContaining({ label: 'Team Model' })],
      teamCatalogFailureCause: { errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE },
    } });
    const serializedOptions: unknown = JSON.parse(serializeVoiceActionExecuteResult('action.options.resolve', listed, { canonicalResult: true }));
    expect(redactVoiceActionExecutionResultForProvider('action.options.resolve', serializedOptions,
      { ...SHARE_ALL, shareDeviceInventory: true }))
      .toMatchObject({ ok: true, result: {
        options: [{ label: 'Team Model' }],
        teamCatalogFailureCause: { errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE },
      } });
    expect(redactVoiceActionExecutionResultForProvider('action.options.resolve', serializedOptions,
      { ...SHARE_ALL, shareDeviceInventory: false })).toMatchObject({ ok: false, errorCode: 'privacy_disabled' });
    const miss = await executor.execute('session.spawn_new', { ...input, spokenModelName: 'Missing Model' }, context);
    expect(miss).toMatchObject({ ok: false, errorCode: 'provider_model_not_found', details: {
      teamCatalogReason: 'unavailable', teamCatalogFailureCause: { errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE },
    } });
    expect(spawn).not.toHaveBeenCalled();
    const result: unknown = JSON.parse(serializeVoiceActionExecuteResult('session.spawn_new', miss, { canonicalResult: true }));
    expect(redactVoiceActionExecutionResultForProvider('spawnSession', result, { ...SHARE_ALL, shareDeviceInventory: true }))
      .toMatchObject({ ok: false, errorCode: 'provider_model_not_found', error: 'provider_model_not_found',
        details: { candidates: [{ label: 'Team Model' }], teamCatalogReason: 'unavailable',
          teamCatalogFailureCause: { errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE } } });
    expect(redactVoiceActionExecutionResultForProvider('spawnSession', result, { ...SHARE_ALL, shareDeviceInventory: false }))
      .toMatchObject({ details: { candidates: [] } });
    expect(redactVoiceActionExecutionResultForProvider('spawnSession', result, { ...SHARE_ALL, shareDeviceInventory: false }))
      .not.toHaveProperty('details.teamCatalogReason');
    expect(await executor.execute('action.options.resolve', { ...options, query: 'Missing Model' }, context))
      .toMatchObject({ ok: false, errorCode: 'provider_model_not_found', details: { teamCatalogReason: 'unavailable' } });
    expect(await executor.execute('session.spawn_new', { ...input, spokenModelName: 'Team Model' },
      { ...context, actionRequestId: 'voice-available-team-model' })).toMatchObject({ ok: true });
    expect(spawn.mock.lastCall?.[0].admittedInput).toMatchObject({
      modelSelection: { ref: { source: 'team_resource', resourceId: 'resource-1', modelId: 'team-model' } },
    });
  });

  it('retains the typed Team refusal without ordinary models and for explicit Team options', async () => {
    const { executor, spawn, input, context, agentTargetKey } = makeVoiceTeamLookupFixture('returned', false);
    expect(await executor.execute('session.spawn_new', { ...input, spokenModelName: 'Unresolved Team model' }, context))
      .toMatchObject({ ok: false, errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE });
    expect(await executor.execute('action.options.resolve', { optionsSourceId: 'teams.credential_models.available',
      draftInput: { machineId: 'machine', backendTargetKey: agentTargetKey } }, context))
      .toMatchObject({ ok: false, errorCode: MACHINE_RPC_TIMEOUT_ERROR_CODE });
    expect(spawn).not.toHaveBeenCalled();
  });

  it('settles caller cancellation during Team lookup without spawning an available ordinary model', async () => {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    const controller = new AbortController();
    const { executor, spawn, input, context } = makeVoiceTeamLookupFixture('thrown', true, async () => {
      entered.resolve();
      await release.promise;
    });
    const pending = executor.execute('session.spawn_new', { ...input, spokenModelName: 'Native Model' }, { ...context, signal: controller.signal });
    try {
      expect(await Promise.race([entered.promise.then(() => 'entered'), pending])).toBe('entered');
      controller.abort();
      release.resolve();
      expect(await pending).toMatchObject({ ok: false, errorCode: 'cancelled' });
      expect(spawn).not.toHaveBeenCalled();
    } finally { release.resolve(); }
  });

  it('preserves slash-separated prose and dates in ordinary tool results with private paths', () => {
    const sample = { message: 'Use and/or in the update due 11/20.' };
    expect(redactVoiceToolResultForProvider('spawnSession', { sample }, {
      ...SHARE_ALL, shareFilePaths: false,
    })).toEqual({ sample });
  });

  it.each(['agents.models.available', 'teams.credential_models.available'])(
    'applies inventory consent and label-only projection to %s lookups', optionsSourceId => {
      const result = { ok: true, optionsSourceId, options: [{ value: 'private-ref', label: 'Model', description: 'Private' }],
        modelCatalog: { private: 'private-ref' }, machineRecipeDetails: { accountId: 'private-account' } };
      expect(redactVoiceToolResultForProvider('resolveActionOptions', result, { ...SHARE_ALL, shareDeviceInventory: true }))
        .toEqual({ ok: true, optionsSourceId, options: [{ label: 'Model' }] });
      expect(redactVoiceToolResultForProvider('resolveActionOptions', result, SHARE_ALL))
        .toEqual({ ok: false, errorCode: 'privacy_disabled', errorMessage: expect.stringMatching(/^I can't see that, because sharing .* turned off\. You can turn it on in Settings, Voice, [^.]*\.$/) });
      expect(redactVoiceActionExecutionResultForProvider('resolveActionOptions', { ok: true, result }, SHARE_ALL))
        .toEqual({ ok: false, errorCode: 'privacy_disabled', error: expect.stringMatching(/^I can't see that, because sharing .* turned off\. You can turn it on in Settings, Voice, [^.]*\.$/) });
    },
  );

  it.each([
    ['sessions.spawn.machines.available', 'Studio Computer', 'private-machine-id'],
    ['host-input:machine', 'Studio Computer', { machineId: 'private-machine-id', serverId: 'private-home' }],
    ['sessions.spawn.paths.recent', 'Private Workspace', '{"kind":"path","path":"/home/example/private-workspace"}'],
    ['host-input:workspace', 'Private Workspace', { path: '/home/example/private-workspace' }],
    ['sessions.spawn.connected_services.available', 'Work Account', 'service:profile:private-profile'],
    ['session.connected_services_auth.available', 'Work Account', { profileId: 'private-profile' }],
    ['sessions.spawn.profiles.available', 'Work Profile', 'private-profile'],
  ])('withholds %s choices without explicit inventory sharing', (optionsSourceId, label, value) => {
    const result = { optionsSourceId, options: [{ label, value, description: 'PRIVATE DESCRIPTION' }] };
    for (const shareDeviceInventory of [false, undefined, 'true']) {
      for (const shareSessionSummary of [false, true]) {
        for (const shareFilePaths of [false, true]) {
          const prefs = { ...SHARE_ALL, shareDeviceInventory, shareSessionSummary, shareFilePaths };
          const direct = Reflect.apply(redactVoiceToolResultForProvider, undefined, ['resolveActionOptions', result, prefs]);
          const wrapped = Reflect.apply(redactVoiceActionExecutionResultForProvider, undefined,
            ['action.options.resolve', { ok: true, result }, prefs]);
          expect(JSON.parse(JSON.stringify(direct))).toEqual({
            ok: false, errorCode: 'privacy_disabled', errorMessage: expect.stringMatching(/^I can't see that, because sharing .* turned off\. You can turn it on in Settings, Voice, [^.]*\.$/),
          });
          expect(JSON.parse(JSON.stringify(wrapped))).toEqual({
            ok: false, errorCode: 'privacy_disabled', error: expect.stringMatching(/^I can't see that, because sharing .* turned off\. You can turn it on in Settings, Voice, [^.]*\.$/),
          });
        }
      }
    }
  });

  it.each([false, true])('retains connected-account selection without sending provider email (summaries=%s)', shareSessionSummary => {
    const result = {
      supportedServiceIds: ['happier.openai/account'],
      profileOptionsByServiceId: { 'happier.openai/account': [
        { profileId: 'work', label: 'Work Account', providerEmail: 'private@example.test', status: 'connected' },
        { profileId: 'personal', providerEmail: 'personal@example.test', status: 'connected' },
        { profileId: 'email-label', label: 'label@example.test', status: 'connected' },
      ] },
      groupOptionsByServiceId: { 'happier.openai/account': [{ groupId: 'group', label: 'Work Pool', providerEmail: 'group@example.test' }] },
      items: [{ value: 'happier.openai/account:profile:personal', label: 'personal@example.test' }],
      agentId: 'private-agent',
    };
    for (const shareFilePaths of [false, true]) {
      const prefs = { ...SHARE_ALL, shareSessionSummary, shareFilePaths, shareDeviceInventory: true };
      const projected = redactVoiceToolResultForProvider('listSpawnConnectedServices', result, prefs);
      const serialized = JSON.stringify(projected);
      expect(serialized).not.toContain('@example.test');
      expect(serialized).not.toContain('private-agent');
      expect(JSON.parse(serialized)).toEqual({
        supportedServiceIds: ['happier.openai/account'],
        profileOptionsByServiceId: { 'happier.openai/account': [
          { profileId: 'work', label: 'Work Account', status: 'connected' },
          { profileId: 'personal', status: 'connected' },
          { profileId: 'email-label', status: 'connected' },
        ] },
        groupOptionsByServiceId: { 'happier.openai/account': [{ groupId: 'group', label: 'Work Pool' }] },
      });
      expect(redactVoiceActionExecutionResultForProvider('sessions.spawn.connected_services.list', { ok: true, result }, prefs))
        .toEqual({ ok: true, result: projected });
      expect(redactVoiceToolResultForProvider('listSpawnConnectedServices', projected, prefs)).toEqual(projected);
      for (const shareDeviceInventory of [false, undefined, 'true']) {
        expect(Reflect.apply(redactVoiceToolResultForProvider, undefined, [
          'listSpawnConnectedServices', result, { ...prefs, shareDeviceInventory },
        ])).toMatchObject({ ok: false, errorCode: 'privacy_disabled' });
      }
    }
  });

  it.each([
    ['unknown_agent', /ask the person which Agent/i],
    ['action_home_not_found', /ask the person to select a Home/i],
  ])('delivers a safe next step for %s without diagnostics', (errorCode, guidance) => {
    const failure = { ok: false, errorCode, error: 'PRIVATE ERROR', details: { secret: 'PRIVATE DETAIL' } };
    const prefs = { ...SHARE_ALL, shareDeviceInventory: true };
    const direct = redactVoiceToolResultForProvider('listSpawnConnectedServices', failure, prefs);
    const wrapped = redactVoiceActionExecutionResultForProvider('listSpawnConnectedServices', failure, prefs);
    expect(UiActionDispatchResultV1Schema.parse({ v: 1, execution: wrapped }).execution).toEqual({
      ok: false, errorCode, error: expect.stringMatching(guidance),
    });
    expect(direct).toEqual(wrapped);
    expect(JSON.stringify(direct)).not.toContain('PRIVATE');
    expect(redactVoiceToolResultForProvider('listSpawnConnectedServices', direct, prefs)).toEqual(direct);
  });

  it('keeps non-inventory action options available with inventory sharing off', () => {
    const result = { optionsSourceId: null, options: [{ label: 'Manual', value: 'manual' }] };
    expect(redactVoiceToolResultForProvider('resolveActionOptions', result, {
      ...SHARE_ALL, shareDeviceInventory: false,
    })).toEqual(result);
  });

  it('withholds a connected account email even when the options source uses it as a label', () => {
    const result = { optionsSourceId: 'sessions.spawn.connected_services.available', options: [
      { value: 'happier.openai/account:profile:work', label: 'Work Account' },
      { value: 'happier.openai/account:profile:personal', label: 'person@example.test' },
    ] };
    expect(redactVoiceToolResultForProvider('resolveActionOptions', result, {
      ...SHARE_ALL, shareSessionSummary: false, shareFilePaths: false, shareDeviceInventory: true,
    })).toEqual({ optionsSourceId: result.optionsSourceId, options: [
      { value: 'happier.openai/account:profile:work', label: 'Work Account' },
      { value: 'happier.openai/account:profile:personal' },
    ] });
  });

  it('retains incompleteness in model options and withholds opaque cursor values', () => {
    const result = { optionsSourceId: 'agents.models.available', options: [{ value: 'private-ref', label: 'Model' }],
      hasMore: true, nextCursor: 'private-model-cursor', totalCount: 3 };
    const prefs = { ...SHARE_ALL, shareDeviceInventory: true };
    expect(redactVoiceActionExecutionResultForProvider('action.options.resolve', { ok: true, result }, prefs))
      .toEqual({ ok: true, result: { optionsSourceId: 'agents.models.available', options: [{ label: 'Model' }], hasMore: true, totalCount: 3 } });
  });

  it('projects runner catalog titles and the task result without selectors or refs', () => {
    const prefs = { ...SHARE_ALL, shareDeviceInventory: true };
    expect(redactVoiceToolResultForProvider('listAgentModels', { ok: true, items: [], scmDiffSummaryCatalog: {
      profiles: [{ title: 'Model', catalogId: 'secret-catalog-id', modelSelector: { providerConnectionId: 'private-ref' } }],
      automaticProfiles: [], discoveryTargetKeys: ['hidden-agent-key'],
    } }, prefs)).toEqual({ ok: true, items: [], scmDiffSummaryCatalog: { profiles: [{ title: 'Model' }], automaticProfiles: [] } });
    expect(redactVoiceToolResultForProvider('listAgentModels', { ok: true, source: 'auto', title: 'Agent and model',
      runner: { modelSelection: { providerConnectionId: 'private-ref' } },
    }, prefs)).toEqual({ ok: true, source: 'auto', title: 'Agent and model' });
  });

  it('decides every free-text field a Session read returns under the summary preference', () => {
    type Node = Readonly<{ type?: string | readonly string[]; enum?: unknown; const?: unknown; anyOf?: Node[]; oneOf?: Node[]; allOf?: Node[]; items?: Node;
      properties?: Readonly<Record<string, Node>> }>;
    const kept = new Set<string>();
    // One sample per free-text field, at its real place in the result, through the real redactor.
    const visit = (node: Node, path: readonly string[]) => {
      for (const branch of [...node.anyOf ?? [], ...node.oneOf ?? [], ...node.allOf ?? []]) visit(branch, path);
      if (node.items) visit(node.items, path);
      if ([node.type].flat().includes('string') && node.enum === undefined && node.const === undefined && path.length > 0) {
        const sample = path.reduceRight<unknown>((value, key) => ({ [key]: value }), 'FREE_TEXT');
        const sent = JSON.stringify(redactVoiceToolResultValue(sample, { ...SHARE_ALL, shareSessionSummary: false }));
        if (sent.includes('FREE_TEXT')) kept.add(path.join('.'));
      }
      for (const [key, child] of Object.entries(node.properties ?? {})) visit(child, [...path, key]);
    };
    visit(z.toJSONSchema(getActionSpec('session.activity.get').outputSchema!, { unrepresentable: 'any' }) as Node, []);
    // Ids, places and online state only. A new field fails here until someone decides whether it describes the Session's work.
    expect([...kept].sort()).toEqual(['lineage.sourceSessionId', 'manager.sessionId', 'origin.discussionParticipant.discussionId',
      'origin.discussionParticipant.participantSlotId', 'origin.runId', 'permissionRequestIds', 'presence', 'sessionId', 'workspace.machineId',
      'workspace.path', 'workspace.projectName', 'workspace.worktreeName']);
  });

  it('holds back a pending question’s words with the request preference and an Inbox row’s names with the summary preference', () => {
    const row = {
      key: 'k', type: 'decision', view: 'needs_you', title: 'PRIVATE TITLE', context: 'PRIVATE FOLDER',
      source: { kind: 'session', id: 's1', serverId: 'home', displayName: 'PRIVATE TITLE' }, focus: { kind: 'session', serverId: 'home', id: 's1' },
      question: { mode: 'continue', lasting: false, type: 'decision', assumption: 'PRIVATE ASSUMPTION', recommendation: 'PRIVATE ADVICE',
        reason: 'PRIVATE REASON', requestId: 'request-1', currentHandler: { kind: 'person' } },
    };
    const inbox = { status: 'ready', items: [row] };
    const read = (prefs: Partial<Record<keyof typeof SHARE_ALL, boolean>>) => JSON.stringify(redactVoiceToolResultForProvider('inbox_get', inbox, { ...SHARE_ALL, ...prefs }));
    expect(JSON.parse(read({}))).toEqual(inbox);
    const withoutRequests = read({ sharePermissionRequests: false });
    for (const words of ['ASSUMPTION', 'ADVICE', 'REASON']) expect(withoutRequests).not.toContain(words);
    const withoutSummary = read({ shareSessionSummary: false });
    expect(withoutSummary).not.toContain('PRIVATE TITLE');
    expect(withoutSummary).not.toContain('PRIVATE FOLDER');
    expect(read({ shareFilePaths: false })).not.toContain('PRIVATE FOLDER');
    // Voice can still open the row.
    for (const sent of [withoutRequests, withoutSummary]) expect(JSON.parse(sent).items[0]).toMatchObject({
      focus: { kind: 'session', serverId: 'home', id: 's1' }, source: { kind: 'session', id: 's1' }, question: { type: 'decision' } });

    const work = { status: 'ready', sessionId: 's1', items: [{ key: 'agent', title: 'PRIVATE TASK', facts: ['PRIVATE DETAIL'], status: { word: 'Working' } }] };
    expect(redactVoiceToolResultForProvider('session_work_get', work, SHARE_ALL)).toEqual(work);
    expect(redactVoiceToolResultForProvider('session_work_get', work, { ...SHARE_ALL, shareSessionSummary: false }))
      .toEqual({ status: 'ready', sessionId: 's1', items: [{ key: 'agent', status: { word: 'Working' } }] });
  });

  it('withholds awareness request state and private work without changing the canonical result', () => {
    const awareness = {
      v: 1, sessionId: 's1', runtime: 'waiting', freshness: 'live', lifecycle: 'active',
      operational: {
        primary: 'action_required',
        // The same preference gates permission prompts and user-action questions, so neither
        // pending agent request may survive as a reason or as the compact primary state.
        reasons: ['action_required', 'permission_required', 'working'],
      },
      currentWork: { title: 'PRIVATE WORK' }, nowLine: 'PRIVATE NOTE', nowLineKind: 'note', statusReason: 'PRIVATE NOTE',
      title: 'PRIVATE TITLE', encryption: 'ready', availability: 'complete',
    };
    const redacted = redactVoiceToolResultValue(awareness, {
      ...SHARE_ALL, shareSessionSummary: false, sharePermissionRequests: false,
    });
    expect(JSON.stringify(redacted)).not.toContain('permission_required');
    expect(JSON.stringify(redacted)).not.toContain('action_required');
    expect(JSON.stringify(redacted)).not.toContain('PRIVATE');
    expect(redacted).toMatchObject({ runtime: 'waiting', operational: { primary: 'working', reasons: ['working'] } });
    expect(awareness.operational.primary).toBe('action_required');
  });
  it.each([
    undefined,
    null,
    {
      shareFilePaths: 'true',
      shareSessionSummary: 'true',
      sharePermissionRequests: 'true',
    },
    {
      shareFilePaths: 1,
      shareSessionSummary: 1,
      sharePermissionRequests: 1,
    },
  ])('fails closed for omitted or malformed redaction prefs=%p', (privacyPrefs) => {
    const result = Reflect.apply(redactVoiceToolResultValue, undefined, [
      {
        title: 'PRIVATE SESSION TITLE',
        locationLabel: 'PRIVATE LOCATION LABEL',
        path: '/Users/alice/Company/PrivateProject/README.md',
        requestId: 'PRIVATE_REQUEST_ID',
        safe: 'visible',
      },
      privacyPrefs,
    ]);
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('PRIVATE SESSION TITLE');
    expect(serialized).not.toContain('PRIVATE LOCATION LABEL');
    expect(serialized).not.toContain('/Users/alice/Company/PrivateProject/README.md');
    expect(serialized).not.toContain('PRIVATE_REQUEST_ID');
    expect(serialized).toContain('visible');
  });

  it.each([
    { shareDeviceInventory: false, shareSessionSummary: true },
    { shareDeviceInventory: true, shareSessionSummary: false },
    { shareDeviceInventory: false, shareSessionSummary: false },
  ])('delivers Home labels and Session titles under their respective Voice settings (%j)', prefs => {
    const result = {
      ok: true, view: 'awareness', boundHomeId: 'home-a', serverId: 'home-b',
      homes: [{ serverId: 'home-b', serverName: 'Private Workshop', availability: 'online' }],
      sessions: [{ sessionId: 'invoice', title: 'Private Invoice' }],
      nextCursor: 'page-two', hasNext: true,
    };
    for (const wrapped of [false, true]) {
      const redact = wrapped ? redactVoiceActionExecutionResultForProvider : redactVoiceToolResultForProvider;
      const redacted = redact('listSessions', wrapped ? { ok: true, result } : result, { ...SHARE_ALL, ...prefs });
      const compact = compactVoiceToolResultForProvider(SESSION_LIST_ACTION_ID_V1, redacted, wrapped);
      const body = wrapped ? (compact as { result: unknown }).result : compact;
      expect(body).toMatchObject({ sessions: [{ sessionId: 'invoice' }], nextCursor: 'page-two', hasNext: true });
      const delivered = JSON.stringify(compact);
      expect(delivered.includes('Private Workshop')).toBe(prefs.shareDeviceInventory);
      expect(delivered.includes('Private Invoice')).toBe(prefs.shareSessionSummary);
    }
    const offline = { ok: false, errorCode: 'network_error',
      details: { homes: result.homes.map(home => ({ ...home, availability: 'offline' })) } };
    expect(JSON.stringify(redactVoiceActionExecutionResultForProvider('listSessions', offline, { ...SHARE_ALL, ...prefs }))
      .includes('Private Workshop')).toBe(prefs.shareDeviceInventory);
  });

  it('drops session titles (summaries) when shareSessionSummary is false', () => {
    const result = redactVoiceToolResultValue(
      { ok: true, session: { id: 's1', title: 'Secret Summary', serverName: 'Box' } },
      { ...SHARE_ALL, shareSessionSummary: false },
    ) as { session: Record<string, unknown> };

    expect(result.session.title).toBeUndefined();
    expect(result.session.id).toBe('s1');
    expect(result.session.serverName).toBe('Box');
  });

  it('drops session titles nested inside session arrays', () => {
    const result = redactVoiceToolResultValue(
      { ok: true, sessions: [{ id: 's1', title: 'Secret A' }, { id: 's2', title: 'Secret B' }] },
      { ...SHARE_ALL, shareSessionSummary: false },
    ) as { sessions: Array<Record<string, unknown>> };

    expect(result.sessions[0]!.title).toBeUndefined();
    expect(result.sessions[1]!.title).toBeUndefined();
    expect(result.sessions.map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('keeps session titles when shareSessionSummary is true', () => {
    const result = redactVoiceToolResultValue(
      { ok: true, session: { id: 's1', title: 'Visible Summary' } },
      SHARE_ALL,
    ) as { session: Record<string, unknown> };

    expect(result.session.title).toBe('Visible Summary');
  });

  it('drops session summary keys under label/name aliases when shareSessionSummary is false (X-L2)', () => {
    const result = redactVoiceToolResultValue(
      { ok: true, sessions: [{ id: 's1', label: 'Secret Label' }, { id: 's2', name: 'Secret Name' }] },
      { ...SHARE_ALL, shareSessionSummary: false },
    ) as { sessions: Array<Record<string, unknown>> };

    expect(result.sessions[0]!.label).toBeUndefined();
    expect(result.sessions[1]!.name).toBeUndefined();
    expect(result.sessions.map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('keeps label/name session keys when shareSessionSummary is true', () => {
    const result = redactVoiceToolResultValue(
      { ok: true, session: { id: 's1', label: 'Visible Label', name: 'Visible Name' } },
      SHARE_ALL,
    ) as { session: Record<string, unknown> };

    expect(result.session.label).toBe('Visible Label');
    expect(result.session.name).toBe('Visible Name');
  });

  it('drops location labels and redacts path-like strings when shareFilePaths is false', () => {
    const result = redactVoiceToolResultValue(
      { ok: true, session: { id: 's1', locationLabel: 'voice-agent' }, path: '/Users/leeroy/secret' },
      { ...SHARE_ALL, shareFilePaths: false },
    ) as { session: Record<string, unknown>; path: string };

    expect(result.session.locationLabel).toBeUndefined();
    expect(result.path).toBe('<path_redacted>');
  });

  it('drops pending permission-request identifiers when sharePermissionRequests is false', () => {
    const result = redactVoiceToolResultValue(
      {
        ok: true,
        sessionId: 's1',
        permissionRequestIds: ['req_1', 'req_2'],
        requestId: 'req_single',
        requestIds: ['req_3', 'req_4'],
      },
      { ...SHARE_ALL, sharePermissionRequests: false },
    ) as { permissionRequestIds?: unknown; requestId?: unknown; requestIds?: unknown; sessionId: string };

    expect(result.permissionRequestIds).toBeUndefined();
    expect(result.requestId).toBeUndefined();
    expect(result.requestIds).toBeUndefined();
    expect(result.sessionId).toBe('s1');
  });

  it('withholds released digest request state, not only identities, when sharing is disabled', () => {
    // The released digest is the other representation of the same Action as awareness above, so
    // it must not disclose the pending request that awareness hides (`ui-web-v0.2.11` behavior).
    const digest = projectSessionActivityCompatibilityV1({
      awareness: {
        v: 1, sessionId: 's1', lifecycle: 'active', runtime: 'waiting', freshness: 'live',
        operational: {
          primary: 'action_required',
          reasons: ['action_required', 'permission_required', 'working'],
        },
        encryption: 'plain', availability: 'complete',
      },
      facts: {
        presence: 'online', active: true, thinking: false, updatedAt: 123,
        permissionRequestIds: ['req_1'],
      },
    });
    expect(digest).toMatchObject({ permissionRequired: true, actionRequired: true, blocked: true });

    const result = redactVoiceToolResultValue(
      digest,
      { ...SHARE_ALL, sharePermissionRequests: false },
    ) as Record<string, unknown>;

    expect(result.permissionRequestIds).toBeUndefined();
    expect(result).toMatchObject({
      ok: true, sessionId: 's1', presence: 'online', active: true, updatedAt: 123,
      // Working is an operational fact of its own and survives the pending-request gate.
      working: true, permissionRequired: false, actionRequired: false, blocked: false,
    });
  });

  it('withholds released digest pending-request counts when sharing is disabled', () => {
    const result = redactVoiceToolResultValue(
      {
        ok: true, sessionId: 's1', active: true, updatedAt: 123,
        pendingCount: 2, pendingPermissionRequestCount: 1, pendingUserActionRequestCount: 1,
      },
      { ...SHARE_ALL, sharePermissionRequests: false },
    ) as Record<string, unknown>;

    expect(result.pendingPermissionRequestCount).toBeUndefined();
    expect(result.pendingUserActionRequestCount).toBeUndefined();
    // `pendingCount` is queued user input, not a pending agent request, so it is not gated here.
    expect(result).toMatchObject({ ok: true, sessionId: 's1', active: true, updatedAt: 123, pendingCount: 2 });
  });

  it('keeps released digest request state when sharePermissionRequests is true', () => {
    const digest = projectSessionActivityCompatibilityV1({
      awareness: {
        v: 1, sessionId: 's1', lifecycle: 'active', runtime: 'waiting', freshness: 'live',
        operational: { primary: 'permission_required', reasons: ['permission_required'] },
        encryption: 'plain', availability: 'complete',
      },
      facts: {
        presence: 'online', active: true, thinking: false, updatedAt: 123,
        permissionRequestIds: ['req_1'],
      },
    });

    expect(redactVoiceToolResultValue(digest, SHARE_ALL)).toMatchObject({
      permissionRequired: true, blocked: true, permissionRequestIds: ['req_1'],
    });
  });

  it('keeps permission-request identifiers when sharePermissionRequests is true', () => {
    const result = redactVoiceToolResultValue(
      { ok: true, permissionRequestIds: ['req_1'] },
      SHARE_ALL,
    ) as { permissionRequestIds: string[] };

    expect(result.permissionRequestIds).toEqual(['req_1']);
  });

  it('fails closed instead of leaking gated values beyond the traversal depth limit', () => {
    let nested: Record<string, unknown> = {
      permissionRequestIds: ['req_deep_secret'],
      title: 'Deep secret session summary',
      path: '/Users/alice/private/deep-secret.txt',
    };
    for (let depth = 0; depth < 24; depth += 1) {
      nested = { child: nested };
    }

    const result = redactVoiceToolResultValue(
      nested,
      {
        shareFilePaths: false,
        shareSessionSummary: false,
        sharePermissionRequests: false,
      },
    );
    const serialized = JSON.stringify(result);

    expect(serialized).not.toContain('req_deep_secret');
    expect(serialized).not.toContain('Deep secret session summary');
    expect(serialized).not.toContain('/Users/alice/private/deep-secret.txt');
  });
});

describe('redactVoiceToolResultForProvider', () => {
  it('names what is on a shared page or window while Session summaries are not shared', () => {
    const elements = [{ role: 'button', name: 'Pay' }, { role: 'textbox', label: 'Amount', value: '20' }];
    for (const actionId of ['browser.automation.semanticSnapshot', 'browser.automation.click', 'computer.query']) {
      expect(redactVoiceActionExecutionResultForProvider(actionId, { ok: true, result: { elements } },
        { ...SHARE_ALL, shareSessionSummary: false })).toEqual({ ok: true, result: { elements } });
    }
  });

  it('names the fields of a form that is asked again in the answer to a decision', () => {
    const browserForm = { fields: [{ label: 'Amount', value: '20' }], submit: { name: 'Pay' } };
    expect(redactVoiceActionExecutionResultForProvider('approval.request.decide', { ok: true, result: { title: 'Private', browserForm } },
      { ...SHARE_ALL, shareSessionSummary: false })).toEqual({ ok: true, result: { browserForm } });
  });

  it('names no computer in a list of Runs while the inventory is not shared', () => {
    const detail = { runId: 'run-1', sessionId: 's1', intent: 'delegate', status: 'failed', startedAtMs: 1 };
    const listed = (shareDeviceInventory: boolean) => redactVoiceActionExecutionResultForProvider('action.options.resolve', { ok: true, result: {
      optionsSourceId: 'execution.runs.ids', options: [{ value: 'run-1' }], executionRunDetails: [{ ...detail, machineLabel: 'Desk' }] } },
      { ...SHARE_ALL, shareDeviceInventory });
    expect(listed(true)).toMatchObject({ result: { executionRunDetails: [{ ...detail, machineLabel: 'Desk' }] } });
    expect(listed(false)).toEqual({ ok: true, result: { optionsSourceId: 'execution.runs.ids', options: [{ value: 'run-1' }], executionRunDetails: [detail] } });
    const runs = { ok: true, runs: [{ ...detail, machineLabel: 'Desk' }] };
    expect(redactVoiceToolResultForProvider('listExecutionRuns', runs, { ...SHARE_ALL, shareDeviceInventory: true })).toEqual(runs);
    expect(redactVoiceToolResultForProvider('listExecutionRuns', runs, { ...SHARE_ALL, shareDeviceInventory: false })).toEqual({ ok: true, runs: [detail] });
  });

  it.each([
    { kind: 'answer', text: 'PRIVATE SESSION TEXT' },
    { kind: 'cancelled', partialText: 'PRIVATE SESSION TEXT' },
  ])('withholds what a Session replied while recent messages are not shared, and says where to change it: $kind', outcome => {
    const messageRef = { kind: 'session', session: { serverId: 'home', sessionId: 's1' }, messageId: 'm1' };
    const sent = { ok: true, result: { status: 'replied', localId: 'l1', outcome: { ...outcome, messageRef } } };
    const redact = (shareRecentMessages?: boolean) => redactVoiceActionExecutionResultForProvider('session.message.send', sent,
      { ...SHARE_ALL, ...(shareRecentMessages === undefined ? {} : { shareRecentMessages }) });
    expect(redact(true)).toEqual(sent);
    for (const withheld of [redact(false), redact()]) {
      expect(JSON.stringify(withheld)).not.toContain('PRIVATE SESSION TEXT');
      // The message was sent and answered; only its words stay behind.
      expect(withheld).toMatchObject({ ok: true, result: { status: 'replied', outcome: { kind: outcome.kind, messageRef,
        withheld: expect.stringContaining('Privacy & data') } } });
    }
  });

  it.each([false, true])('projects an addressed Session reply with an additional target: %s', async includeRefusal => {
    const target = { serverId: 'home', sessionId: 's1' };
    const other = { serverId: 'other-home', sessionId: 's2' };
    const messageRef = { kind: 'session' as const, session: target, messageId: 'm1' };
    const answer = { kind: 'answer' as const, text: 'MAPLE READY', messageRef };
    const refused = { ok: false as const, errorCode: 'permission_denied', error: 'permission_denied' };
    const executor = createActionExecutor({
      resolveSessionReference: async ({ context, sessionId }) => {
        const address = [target, other].find(entry => entry.serverId === context.serverId && entry.sessionId === sessionId);
        return address ? { kind: 'unique', address } : { kind: 'none' };
      },
      sessionSendMessage: async ({ sessionId }) => sessionId === other.sessionId
        ? refused : { status: 'replied', localId: 'l1', outcome: answer },
    });
    const actionId = 'session.message.send';
    const result = await executor.execute(actionId, {
      sessionId: { selector: 'sessions', addresses: includeRefusal ? [target, other] : [target] },
      message: 'Send a reply.', reply: 'wait',
    }, { surface: 'voice', authority: 'present_user', serverId: target.serverId });
    const envelope = (outcome: unknown) => ({ ok: true, result: { kind: 'fanout', results: [
      { target, result: { ok: true, result: { status: 'replied', localId: 'l1', outcome } } },
      ...(includeRefusal ? [{ target: other, result: { ...refused, requestId: expect.any(String) } }] : []),
    ] } });
    expect(result).toEqual(envelope(answer));
    expect(redactVoiceActionExecutionResultForProvider(actionId, result, { ...SHARE_ALL, shareRecentMessages: true })).toEqual(result);
    expect(redactVoiceActionExecutionResultForProvider(actionId, result, { ...SHARE_ALL, shareRecentMessages: false }))
      .toEqual(envelope({ kind: 'answer', messageRef, withheld: expect.any(String) }));
  });

  const runState = { runId: 'run-1', intent: 'delegate', status: 'failed', startedAtMs: 1 };
  const runWithWords = { ...runState, error: { code: 'invalid_output', message: 'AGENT WORDS' },
    inputTurns: { occurrenceId: 'o1', last: { turnId: 't1', inputIds: ['i1'], state: 'completed', result: { kind: 'text', value: 'AGENT WORDS' } } } };
  const runWithoutWords = { ...runState, error: { code: 'invalid_output' },
    inputTurns: { occurrenceId: 'o1', last: { turnId: 't1', inputIds: ['i1'], state: 'completed' } } };
  const answered = { run: runWithWords, latestToolResult: { deliverablesDigest: [{ details: 'AGENT WORDS' }] },
    structuredMeta: { kind: 'delegate.v1', payload: 'AGENT WORDS' }, reviewFindings: { title: 'AGENT WORDS' },
    questionOffers: [{ requestId: 'q1', questions: [{ question: 'AGENT WORDS' }] }] };
  it.each([
    { actionId: 'execution.run.get', sent: answered, kept: { run: runWithoutWords } },
    { actionId: 'execution.run.list', sent: { runs: [runWithWords, runState] }, kept: { runs: [runWithoutWords, runState] } },
    { actionId: 'execution.run.wait', sent: { ok: true, status: 'failed', result: answered }, kept: { ok: true, status: 'failed', result: { run: runWithoutWords } } },
    { actionId: 'execution.run.start', sent: { runId: 'run-1', wait: { ok: true, status: 'failed', result: answered } },
      kept: { runId: 'run-1', wait: { ok: true, status: 'failed', result: { run: runWithoutWords } } } },
    { actionId: 'execution.run.action', sent: { ok: true, updatedToolResult: 'AGENT WORDS' }, kept: { ok: true } },
    { actionId: 'subagents.delegate.start', sent: { intent: 'delegate', results: [{ runId: 'run-1', wait: { ok: true, result: answered } }] },
      kept: { intent: 'delegate', results: [{ runId: 'run-1', wait: { ok: true, result: { run: runWithoutWords } } }] } },
  ])('withholds what an agent wrote in a Run while recent messages are not shared, and keeps how far it is: $actionId', ({ actionId, sent, kept }) => {
    const redact = (shareRecentMessages: boolean) => redactVoiceActionExecutionResultForProvider(actionId, { ok: true, result: sent },
      { ...SHARE_ALL, shareRecentMessages });
    expect(redact(true)).toEqual({ ok: true, result: sent });
    expect(redact(false)).toEqual({ ok: true, result: { ...kept, withheld: expect.stringContaining('Privacy & data') } });
    // Nothing was left out, so nothing is said about it.
    expect(redactVoiceActionExecutionResultForProvider('execution.run.list', { ok: true, result: { runs: [runState] } },
      { ...SHARE_ALL, shareRecentMessages: false })).toEqual({ ok: true, result: { runs: [runState] } });
  });

  const flowRun = { id: 'flow-1', state: 'skipped', skippedReason: 'no_work', revision: 3 };
  const flowRunWithWords = { ...flowRun, skippedSummary: 'AGENT WORDS' };
  // What the person or the author of the Workflow wrote stays, also where it has the same names.
  const authored = { blocks: [{ id: 'write', kind: 'step', input: [{ kind: 'literal', value: 'AUTHOR' }], result: { type: 'text' } }] };
  const stepIndex = { id: 'step-1', runId: 'flow-1', lifecycle: 'completed', attempt: '0' };
  const stepState = { kind: 'happier.workflow-progress.v1', blockKind: 'action', attempt: '0', timing: { startedAt: '2026-12-24T00:00:00.000Z' } };
  const step = { index: stepIndex, progress: { ...stepState, reason: { code: 'action_failed' },
    frame: { ownerBlockId: 'each', source: { kind: 'item', index: '1' } }, container: { kind: 'loop', closing: { code: 'done', outcome: { kind: 'decision' } } },
    execution: { kind: 'action', actionId: 'session.message.send', actionRequestId: 'request-1' } } };
  const stepWithWords = { index: stepIndex, progress: { ...step.progress, reason: { code: 'action_failed', message: 'AGENT WORDS' },
    input: 'AGENT WORDS', result: { answer: 'AGENT WORDS' }, replyOutcome: { kind: 'answer', result: 'AGENT WORDS' }, interaction: { question: 'AGENT WORDS' },
    validationIssues: [{ message: 'AGENT WORDS' }], recovery: { conversation: 'fresh_agent' },
    frame: { ownerBlockId: 'each', source: { kind: 'item', index: '1', displayLabel: 'AGENT WORDS' } },
    container: { kind: 'loop', frameInputs: { topic: 'AGENT WORDS' }, closing: { code: 'done', outcome: { kind: 'decision', value: 'AGENT WORDS', reason: 'AGENT WORDS' } } },
    execution: { ...step.progress.execution, input: { message: 'AGENT WORDS' }, output: { text: 'AGENT WORDS' } } } };
  const stepWithoutWords = { ...step, progress: { ...step.progress, recovery: { conversation: 'fresh_agent' } } };
  it.each([
    { actionId: 'workflow.run.get',
      sent: { run: flowRunWithWords, definition: authored, result: 'AGENT WORDS', finalOutputInvocationId: 'step-1',
        triggerEventValues: [{ event: { id: 'run.ended' }, path: ['output'], value: 'AGENT WORDS' }] },
      kept: { run: flowRun, definition: authored, finalOutputInvocationId: 'step-1', triggerEventValues: [{ event: { id: 'run.ended' }, path: ['output'] }] } },
    { actionId: 'workflow.run.wait', sent: { observation: 'terminal', run: flowRunWithWords, result: { answer: 'AGENT WORDS' } }, kept: { observation: 'terminal', run: flowRun } },
    { actionId: 'workflow.run.list', sent: { runs: [flowRunWithWords], activeWaits: [stepWithWords] }, kept: { runs: [flowRun], activeWaits: [stepWithoutWords] } },
    { actionId: 'workflow.activity.list', sent: { retained: { runs: [flowRunWithWords] } }, kept: { retained: { runs: [flowRun] } } },
    { actionId: 'workflow.run.invocations.get', sent: { invocation: stepWithWords }, kept: { invocation: stepWithoutWords } },
    { actionId: 'workflow.run.invocations.list', sent: { invocations: [stepIndex], invocationDetails: [stepWithWords] }, kept: { invocations: [stepIndex], invocationDetails: [stepWithoutWords] } },
    { actionId: 'workflow.run.invocations.publish_draft', sent: { invocation: stepWithWords }, kept: { invocation: stepWithoutWords } },
  ])('withholds what an agent wrote in a Workflow Run while recent messages are not shared, and keeps how far it is: $actionId', ({ actionId, sent, kept }) => {
    const redact = (result: unknown, shareRecentMessages: boolean) => redactVoiceActionExecutionResultForProvider(actionId, { ok: true, result },
      { ...SHARE_ALL, shareRecentMessages });
    expect(redact(sent, true)).toEqual({ ok: true, result: sent });
    expect(redact(sent, false)).toEqual({ ok: true, result: { ...kept, withheld: expect.stringContaining('Privacy & data') } });
    expect(redact(kept, false)).toEqual({ ok: true, result: kept });
  });

  it('withholds the Session text a Memory search or window quotes while recent messages are not shared', () => {
    const at = { sessionId: 's1', seqFrom: 1, seqTo: 2, createdAtFromMs: 1, createdAtToMs: 2 };
    const found = { v: 1, ok: true, hits: [{ ...at, summary: 'PRIVATE SESSION TEXT', score: 1, messages: [{ seq: 2, role: 'user', text: 'PRIVATE SESSION TEXT' }] },
      { type: 'artifact', location: 'facts', summary: 'A saved fact', score: 1 }] };
    const window = { v: 1, snippets: [{ ...at, text: 'PRIVATE SESSION TEXT' }], citations: [] };
    const off = { ...SHARE_ALL, shareRecentMessages: false }, on = { ...SHARE_ALL, shareRecentMessages: true };
    expect(redactVoiceToolResultForProvider('memorySearch', found, on)).toEqual(found);
    expect(redactVoiceToolResultForProvider('memorySearch', found, off)).toEqual({ ...found, hits: [
      { ...at, score: 1, messages: [{ seq: 2, role: 'user' }], withheld: expect.stringContaining('Privacy & data') }, found.hits[1]] });
    expect(redactVoiceToolResultForProvider('memoryGetWindow', window, on)).toEqual(window);
    expect(redactVoiceToolResultForProvider('memoryGetWindow', window, off)).toMatchObject({ ok: false, errorCode: 'privacy_disabled' });
  });

  it('keeps explicitly-authorized current UI labels independent from session-summary sharing', () => {
    const result = redactVoiceToolResultForProvider(
      'readCurrentUiContext',
      {
        navigation: { area: 'plugin', screen: 'detail', title: 'Triage issue' },
        entity: { kind: 'github_issue', label: 'happier#123' },
        commands: [{ id: 'open-124', title: 'Open issue #124' }],
        detail: { path: '/Users/alice/private-repo/issue.md' },
      },
      {
        ...SHARE_ALL,
        shareFilePaths: false,
        shareSessionSummary: false,
      },
    );

    expect(result).toEqual({
      navigation: { area: 'plugin', screen: 'detail', title: 'Triage issue' },
      entity: { kind: 'github_issue', label: 'happier#123' },
      commands: [{ id: 'open-124', title: 'Open issue #124' }],
      detail: { path: '<path_redacted>' },
    });
  });

  it('projects Action and current-UI command outcomes to a bounded public settlement', () => {
    const invokeActionTool = getActionSpec('action.invoke').bindings?.voiceClientToolName;
    const invokeCurrentUiCommandTool = getActionSpec('ui.current_context.command.invoke')
      .bindings?.voiceClientToolName;
    if (!invokeActionTool || !invokeCurrentUiCommandTool) {
      throw new Error('Expected canonical Voice tool bindings');
    }

    const privateResult = {
      ok: false,
      errorCode: 'stale_surface',
      errorMessage: 'raw provider failure: credential=private-token',
      result: {
        credential: { token: 'private-token' },
        providerId: 'private-provider',
        connectionId: 'private-connection',
        originalInput: { body: 'private action body' },
        error: { message: 'raw provider failure' },
      },
      action: { pluginId: 'acme.triage', localId: 'comment' },
      commandId: 'current-ui-command:private-selection',
    };

    expect(redactVoiceToolResultForProvider(invokeActionTool, privateResult, SHARE_ALL)).toEqual({
      ok: false,
      errorCode: 'stale_surface',
      errorMessage: 'stale_surface',
    });
    expect(redactVoiceToolResultForProvider(invokeCurrentUiCommandTool, {
      ...privateResult,
      ok: true,
    }, SHARE_ALL)).toEqual({ ok: true });
    expect(redactVoiceToolResultForProvider(invokeActionTool, {
      ok: false,
      errorCode: 'tool_cancelled',
      errorMessage: 'raw cancellation diagnostics',
    }, SHARE_ALL)).toEqual({
      ok: false,
      errorCode: 'tool_cancelled',
      errorMessage: 'tool_cancelled',
    });
    expect(redactVoiceToolResultForProvider(invokeActionTool, {
      ok: false,
      errorCode: 'outcome_unknown',
      errorMessage: 'private issued Action diagnostics',
    }, SHARE_ALL)).toEqual({
      ok: false,
      errorCode: 'outcome_unknown',
      errorMessage: 'outcome_unknown',
    });

    // Ordinary read-only tool results can legitimately carry identifiers; the
    // Action projection must not turn into a global identifier scrubber.
    expect(redactVoiceToolResultForProvider('getSessionSummary', {
      ok: true,
      providerId: 'visible-provider',
      connectionId: 'visible-connection',
    }, SHARE_ALL)).toEqual({
      ok: true,
      providerId: 'visible-provider',
      connectionId: 'visible-connection',
    });
  });
});
