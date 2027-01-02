import { describe, expect, it, vi } from 'vitest';

import {
  addSessionShareRecipientsV1,
  createSessionOwnerMetadataV1,
  projectSessionOwnerCompatibilityViewV1,
  projectSessionMetadataRetentionSourceV1,
  projectSessionSharedMetadataV1,
  projectSessionObservedControlsV1,
  readSessionMessageCollectV1,
  readSessionOwnLeveledSettingV1,
  readSessionModesMetadata,
  removeSessionShareAccountV1,
  SessionOwnerModeCatalogV1Schema,
  SessionOwnerModeCatalogV2Schema,
  SessionSharedMetadataV1Schema,
} from './sessionMetadataSchemasV1.js';
import { readSessionModelsMetadata } from './sessionControlMetadataAliases.js';
import { normalizeSessionMetadataForRead } from './terminalMetadata.js';
import { SessionPermissionApprovalReviewerClaimV1Schema } from '../permissions/v1.js';
import { mapAcpRegistryAgentToDefinitionV1 } from '../../acp/catalog/registry/mapAcpRegistryAgentV1.js';
import { ACP_REGISTRY_V1_FIXTURE } from '../../registries/formats/fixtures/acpRegistryV1Fixture.js';
import { acpRegistryAdapterV1 } from '../../registries/formats/acpRegistry.js';
import { BUILT_IN_ACP_REGISTRY_SOURCE_V1, BUILT_IN_REGISTRY_SOURCES_V1 } from '../../registries/registrySourcesV1.js';
import { buildConfiguredAcpAgentSelectionV1 } from '../../agents/executionTargetV1.js';

describe('Session share statement', () => {
  it('survives the rewrite every metadata writer performs, and stays out of owner-private metadata', () => {
    const metadata = addSessionShareRecipientsV1({ path: '/work', host: 'holder' },
      [{ kind: 'team', teamId: 'team-a' }, { kind: 'account', accountId: 'person' }]);
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    expect(sharedMetadata.teamShareStatementV1).toEqual({ v: 1, teamIds: ['team-a'], accountIds: ['person'] });
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Expected owner metadata');
    expect(JSON.stringify(owner.ownerMetadata)).not.toContain('team-a');
    const rewritten = projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata });
    expect(projectSessionSharedMetadataV1({ metadata: rewritten }).teamShareStatementV1).toEqual(sharedMetadata.teamShareStatementV1);
  });

  it('commits nothing when the recipient is already stated, and leaves no empty statement behind', () => {
    const person = [{ kind: 'account' as const, accountId: 'person' }];
    const metadata = addSessionShareRecipientsV1({ path: '/work' }, person);
    expect(addSessionShareRecipientsV1(metadata, person)).toBe(metadata);
    expect(removeSessionShareAccountV1(metadata, 'person')).toEqual({ path: '/work' });
  });
});

describe('Project Source metadata', () => {
  it('survives the owner compatibility round trip as a shared opaque ID', () => {
    const metadata = { projectSourceId: 'source-from-checkout', path: '/work' };
    const shared = { v: 1, projectSourceId: metadata.projectSourceId } as const;
    expect(projectSessionSharedMetadataV1({ metadata })).toEqual(shared);
    expect(SessionSharedMetadataV1Schema.parse(shared)).toEqual(shared);
    expect(SessionSharedMetadataV1Schema.safeParse({ ...shared, projectSourceName: 'Private name' }).success).toBe(false);

    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Expected owner metadata');
    expect(owner.ownerMetadata).not.toHaveProperty('projectSourceId');
    const rewritten = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: shared, ownerMetadata: owner.ownerMetadata });
    expect(projectSessionSharedMetadataV1({ metadata: rewritten })).toEqual(shared);
  });

  it('preserves the shared ID through the released 0.2.29 plain socket reader shape', () => {
    const projectSourceId = 'source-from-checkout';
    const wire = JSON.stringify(projectSessionSharedMetadataV1({ metadata: { projectSourceId } }));

    // cli-v0.2.29 (c239aa8416) sessionStateUpdateHandling.ts reads plain socket metadata
    // through tryParseJsonObject, then normalizeSessionMetadataForRead. The normalizer
    // in the tag's sessionMetadata/terminalMetadata.ts has the same body as today's.
    const decoded: unknown = JSON.parse(wire);
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new Error('Expected plain JSON object');
    const normalized = normalizeSessionMetadataForRead(decoded as Record<string, unknown>);
    expect(normalized).toEqual({ v: 1, projectSourceId });
  });
});

describe('Session start Project selection metadata', () => {
  it('round-trips an admitted selection through the owner view and keeps it out of shared metadata', () => {
    const selection = { sourceRef: { serverId: 'home', sourceId: 'source' } };
    const metadata = { path: '/work', work: { sessionStartProjectContextV1: selection } };
    const shared = projectSessionSharedMetadataV1({ metadata });
    const owner = createSessionOwnerMetadataV1({ metadata });
    expect(owner).toMatchObject({ ok: true, ownerMetadata: { work: { sessionStartProjectContextV1: selection } } });
    if (!owner.ok) throw new Error('Expected owner metadata');
    const view = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: shared, ownerMetadata: owner.ownerMetadata });
    expect(view).toMatchObject({ work: { sessionStartProjectContextV1: selection } });
    expect(shared).not.toHaveProperty('work');
    expect(projectSessionMetadataRetentionSourceV1('shared', view)).not.toHaveProperty('work');
  });
});

describe('Session message collection metadata', () => {
  it('keeps the birth choice private even when a shared metadata writer retains unknown fields', () => {
    const raw = { v: 1, sessionMessageCollect: { afterMinutes: 5 }, futureSharedFact: true };
    expect(projectSessionMetadataRetentionSourceV1('shared', raw)).toEqual({ v: 1, futureSharedFact: true });
    expect(readSessionMessageCollectV1({ v: 1, runtime: { tellLeadWhenQuietAfterMs: 120_000 } })).toBeNull();
  });

  it('lets a current Bot choice override birth except when birth fixed the interval', () => {
    const work = { bot: { kind: 'bot' }, settings: { sessionMessageCollect: { afterMinutes: 8 } } };
    expect(readSessionMessageCollectV1({ v: 1, work })).toBe(8);
    expect(readSessionMessageCollectV1({ v: 1, work, runtime: { sessionMessageCollect: { afterMinutes: 3 } } })).toBe(8);
    expect(readSessionMessageCollectV1({ v: 1, work, runtime: {
      sessionMessageCollect: { afterMinutes: 3, fixedAtBirth: true },
    } })).toBe(3);
  });

  it('lets a current Bot choice override its start for repair and check-in except a fixed one', () => {
    const bot = { kind: 'bot' };
    const started = { value: { maxRounds: 1 }, source: 'preset' };
    const chosen = { automaticFixRounds: { maxRounds: 0 } };
    const read = (work: object) => readSessionOwnLeveledSettingV1(JSON.parse(JSON.stringify({ v: 1, work })), 'automaticFixRounds');
    expect(read({ sessionStartSettingsV1: { automaticFixRounds: started } })).toEqual(started);
    expect(read({ bot, settings: chosen, sessionStartSettingsV1: { automaticFixRounds: started } })).toEqual({ value: { maxRounds: 0 }, source: 'bot' });
    const fixed = { value: { maxRounds: 5 }, source: 'team', fixed: true };
    expect(read({ bot, settings: chosen, sessionStartSettingsV1: { automaticFixRounds: fixed } })).toEqual(fixed);
    expect(read({ bot })).toBeUndefined();
  });

  it.each([0, -1, 1.5])('refuses a collection interval of %s minutes on write', afterMinutes => {
    const metadata = { sessionMessageCollect: { afterMinutes } };
    expect(createSessionOwnerMetadataV1({ metadata })).toMatchObject({
      ok: false, unsupportedFields: ['runtime.sessionMessageCollect.afterMinutes'],
    });
    expect(readSessionMessageCollectV1(metadata)).toBeNull();
  });
});

describe('retained metadata projection', () => {
  // Recorded producer: cli-v0.2.29 createVendorResumeIdMetadataPublisher with the agy manifest's `agySessionId`.
  it.each(['input', 'stored'] as const)('keeps the conversation of a 0.2 Antigravity Session in its 0.3 field (%s)', purpose => {
    const metadata = { path: '/work', flavor: 'agy', agySessionId: 'released-conversation' };
    const converted = createSessionOwnerMetadataV1({ metadata }, purpose);
    if (!converted.ok) throw new Error(`Refused: ${converted.unsupportedFields.join()}`);
    expect(converted.ownerMetadata.nativeSession).toEqual({ antigravitySessionId: 'released-conversation' });
    const current = createSessionOwnerMetadataV1({ metadata: { ...metadata, antigravitySessionId: 'current-conversation' } }, purpose);
    if (!current.ok) throw new Error('Expected owner metadata');
    expect(current.ownerMetadata.nativeSession).toEqual({ antigravitySessionId: 'current-conversation' });
  });

  it('writes released configured ACP identity once and preserves it through the next owner write', () => {
    const metadata = {
      path: '/work',
      flavor: 'acp:review-bot',
      acpConfiguredBackendV1: { v: 1, updatedAt: 1, backendId: 'review-bot', title: 'Review Bot' },
      customAcpSessionId: 'released-native-conversation',
    };
    const converted = createSessionOwnerMetadataV1({ metadata }, 'stored');
    if (!converted.ok) throw new Error('Expected owner metadata');
    expect(converted.ownerMetadata.nativeSession).toMatchObject({
      nativeResumeIdentityV1: { v: 1, vendorResumeId: metadata.customAcpSessionId },
      runtimeDescriptorV1: { agent: { definitionId: 'review-bot' } },
    });

    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    const projected = projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: converted.ownerMetadata });
    const rewritten = createSessionOwnerMetadataV1({ metadata: projected }, 'stored');
    if (!rewritten.ok) throw new Error('Expected owner metadata on rewrite');
    expect(rewritten.ownerMetadata.nativeSession).toEqual(converted.ownerMetadata.nativeSession);
  });

  it('reads the first present Session model alias, including an explicitly undefined primary', () => {
    const current = { currentModelId: 'native/current' };
    const legacy = { currentModelId: 'native/legacy' };

    expect(readSessionModelsMetadata({ sessionModelsV1: current, acpSessionModelsV1: legacy })).toBe(current);
    expect(readSessionModelsMetadata({ acpSessionModelsV1: legacy })).toBe(legacy);
    const suppressed = { sessionModelsV1: undefined, acpSessionModelsV1: legacy };
    expect(readSessionModelsMetadata(suppressed)).toBeUndefined();
    expect(projectSessionObservedControlsV1({ acpSessionModelsV1: legacy })).toMatchObject({
      model: { id: 'native/legacy' },
    });
    expect(projectSessionObservedControlsV1(suppressed)).toBeUndefined();
  });

  it('reports the current native thought level from the selected model in Session Status', () => {
    const thoughtLevel = {
      id: 'thought_level',
      category: 'thought_level',
      type: 'select',
      currentValue: 'low',
      options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }],
    };
    const catalog = {
      currentModelId: 'gemini-4-hydrogen',
      availableModels: [
        { id: 'other-model', modelOptions: [{ ...thoughtLevel, currentValue: 'high' }] },
        { id: 'gemini-4-hydrogen', modelOptions: [thoughtLevel] },
      ],
    };
    expect(projectSessionObservedControlsV1({ sessionModelsV1: catalog })).toEqual({
      model: { id: 'gemini-4-hydrogen', reasoningEffort: 'low' },
    });
    expect(projectSessionObservedControlsV1({ sessionModelsV1: {
      ...catalog,
      availableModels: [catalog.availableModels[0]],
    } })).toEqual({ model: { id: 'gemini-4-hydrogen' } });
  });

  it('projects the hidden retained linked-session descriptor without losing its native Agent state', () => {
    const descriptor = { v: 1, agentId: 'example-agent', agent: { nativeState: { keep: true } } };
    const link = { v: 1, agentId: 'example-agent', machineId: 'machine', remoteSessionId: 'native',
      source: { kind: 'plugin-owned-source', contractVersion: 1, pluginCursor: { keep: true } },
      runtimeDescriptorV1: descriptor };
    const expected = createSessionOwnerMetadataV1({ metadata: { externalSessionV1: link } });
    expect(expected.ok).toBe(true);
    const retained = { ...link, runtimeDescriptorV1: { ...descriptor, retired: true } };
    expect(createSessionOwnerMetadataV1({ metadata: { externalSessionV1: retained } }, 'stored')).toEqual(expected);
    expect(createSessionOwnerMetadataV1({ metadata: { externalSessionV1: retained } }).ok).toBe(false);
    expect(createSessionOwnerMetadataV1({ metadata: { externalSessionV1: { ...retained,
      runtimeDescriptorV1: { ...descriptor, v: 2, retired: true } } } }, 'stored').ok).toBe(false);
  });
  it('projects an unsigned retained reviewer display claim without accepting invalid origin or scope', () => {
    const claim = { version: 1, origin: 'approvalReviewer', decision: 'approved', scope: 'request' };
    const request = { tool: 'Tool', createdAt: 10, completedAt: 11, status: 'approved', permissionDecisionClaimV1: claim };
    const expected = { v: 1, publicAgentState: { completedRequests: { request } } };
    expect(projectSessionSharedMetadataV1({ metadata: {}, agentState: { completedRequests: { request } } })).toEqual(expected);
    const project = (value: unknown) => projectSessionSharedMetadataV1({ metadata: {},
      agentState: { completedRequests: { request: { ...request, permissionDecisionClaimV1: value } } } });
    expect(project({ ...claim, retired: true })).toEqual(expected);
    expect(SessionPermissionApprovalReviewerClaimV1Schema.safeParse({ ...claim, retired: true }).success).toBe(false);
    for (const invalid of [{ ...claim, origin: 'presentUser', retired: true }, { ...claim, scope: 'session', retired: true }]) {
      expect(project(invalid)).not.toHaveProperty('publicAgentState.completedRequests.request.permissionDecisionClaimV1');
    }
  });

  it('keeps opaque Agent recovery data while projecting retained descriptor and legacy goal annotations', () => {
    const metadata = { runtimeDescriptorV1: { v: 1, agentId: 'codex',
      agent: { providerSessionId: 'thread', opaqueNativeState: { retired: true } } },
      sessionGoalV1: { objective: 'Goal', updatedAt: 10 } };
    const expected = createSessionOwnerMetadataV1({ metadata });
    expect(expected.ok).toBe(true);
    const retained = { runtimeDescriptorV1: { ...metadata.runtimeDescriptorV1, retired: true },
      sessionGoalV1: { ...metadata.sessionGoalV1, retired: true } };
    expect(createSessionOwnerMetadataV1({ metadata: retained }, 'stored')).toEqual(expected);
    expect(createSessionOwnerMetadataV1({ metadata: retained }).ok).toBe(false);
    expect(createSessionOwnerMetadataV1({ metadata: { ...retained,
      sessionGoalV1: { ...retained.sessionGoalV1, updatedAt: -1 } } }, 'stored').ok).toBe(false);
  });

  it('reads current and predecessor mode catalogs while fresh mode facts stay closed', () => {
    const catalog = { v: 2, agentId: 'codex', updatedAt: 10, currentModeId: null,
      availableModes: [{ id: 'plan', name: 'Plan' }] };
    const retained = { ...catalog, retired: true,
      availableModes: [{ ...catalog.availableModes[0], retired: true }] };
    expect(readSessionModesMetadata({ sessionModesV2: retained })).toEqual(catalog);
    const predecessor = { ...catalog, v: 1, currentModeId: 'plan' };
    expect(readSessionModesMetadata({ sessionModesV1: { ...predecessor, retired: true,
      availableModes: retained.availableModes } })).toEqual({ ...predecessor, v: 2 });
    expect(readSessionModesMetadata({ sessionModesV2: { ...retained, updatedAt: -1 } })).toBeNull();
    expect(SessionOwnerModeCatalogV2Schema.safeParse(retained).success).toBe(false);
    expect(SessionOwnerModeCatalogV1Schema.safeParse({ ...predecessor, retired: true }).success).toBe(false);
  });

  it('projects typed retained display facts without forwarding their unknown fields', () => {
    const metadata = { summary: { text: 'Summary', updatedAt: 10 },
      agentPresentation: { agentId: 'codex', label: 'Codex' },
      sessionGuardStateV1: { v: 1, kind: 'configured', ceilingBytes: null },
      actionConfirmationsV1: { v: 1, requests: {}, completedRequests: {} },
      forkVisualsV1: { v: 1, copies: [{ status: 'not_copied', originServerId: 'home',
        originSessionId: 'parent', originItemId: 'original' }] } };
    const retained = { summary: { ...metadata.summary, retired: true },
      agentPresentation: { ...metadata.agentPresentation, retired: true },
      sessionGuardStateV1: { ...metadata.sessionGuardStateV1, retired: true },
      actionConfirmationsV1: { ...metadata.actionConfirmationsV1, retired: true },
      forkVisualsV1: { ...metadata.forkVisualsV1, retired: true,
        copies: [{ ...metadata.forkVisualsV1.copies[0], retired: true }] } };
    expect(projectSessionSharedMetadataV1({ metadata: retained })).toEqual({ v: 1, ...metadata });
    expect(projectSessionSharedMetadataV1({ metadata: { summary: { ...retained.summary, updatedAt: -1 } } }))
      .toEqual({ v: 1 });
    expect(SessionSharedMetadataV1Schema.safeParse({ v: 1, ...retained }).success).toBe(false);
  });

  it('shows a recipient the current model of a Session that keeps an older applied-model record', () => {
    const agentPresentation = { agentId: 'codex' };
    const sessionAppliedModelV1 = { v: 1, provider: 'codex', updatedAt: 1, modelId: 'model-before' };
    expect(projectSessionSharedMetadataV1({ metadata: { agentPresentation, sessionAppliedModelV1,
      sessionModelsV1: { currentModelId: 'model-now' } } }).agentPresentation).toEqual({ ...agentPresentation, modelId: 'model-now' });
    expect(projectSessionSharedMetadataV1({ metadata: { agentPresentation, sessionAppliedModelV1 } }).agentPresentation)
      .toEqual({ ...agentPresentation, modelId: 'model-before' });
  });

  it('separates retained legacy owner conversion from fresh metadata admission', () => {
    const metadata = { work: { memoryEnabled: true, viewPreferences: { toolCalls: 'shown' } },
      sessionModesV2: { v: 2, agentId: 'codex', updatedAt: 10, currentModeId: null,
        availableModes: [{ id: 'plan', name: 'Plan' }] } };
    const expected = createSessionOwnerMetadataV1({ metadata });
    expect(expected.ok).toBe(true);
    const retained = { ...metadata, retired: true,
      work: { ...metadata.work, retired: true,
        viewPreferences: { showToolCalls: true, retired: true } },
      sessionModesV2: { ...metadata.sessionModesV2, retired: true,
        availableModes: [{ ...metadata.sessionModesV2.availableModes[0], retired: true }] } };
    expect(createSessionOwnerMetadataV1({ metadata: retained }, 'stored')).toEqual(expected);
    expect(createSessionOwnerMetadataV1({ metadata: retained }).ok).toBe(false);
    expect(createSessionOwnerMetadataV1({ metadata: { ...retained, work: { memoryEnabled: 'yes' } } }, 'stored').ok).toBe(false);
  });

  it('converts an old view preference on retained reads and admits Hidden on new writes', () => {
    const retained = createSessionOwnerMetadataV1({
      metadata: { work: { viewPreferences: { showToolCalls: false } } },
    }, 'stored');
    expect(retained).toMatchObject({ ok: true, ownerMetadata: { work: { viewPreferences: { toolCalls: 'grouped' } } } });

    const created = createSessionOwnerMetadataV1({
      metadata: { work: { viewPreferences: { toolCalls: 'hidden' } } },
    });
    expect(created).toMatchObject({ ok: true, ownerMetadata: { work: { viewPreferences: { toolCalls: 'hidden' } } } });
  });
});

describe('released Goose Session metadata', () => {
  it('does not rederive the fixed ACP Registry address on each retained Goose metadata read', () => {
    const metadata = {
      path: '/work', host: 'machine', flavor: 'goose',
      acpTransportV1: { v: 1, provider: 'goose' }, gooseSessionId: 'native-goose-id',
    };
    const encode = vi.spyOn(TextEncoder.prototype, 'encode');
    try {
      for (let index = 0; index < 64; index++) {
        expect(createSessionOwnerMetadataV1({ metadata }, 'stored')).toMatchObject({
          ok: true,
          ownerMetadata: { nativeSession: { nativeResumeIdentityV1: { v: 1, vendorResumeId: 'native-goose-id' } } },
        });
      }
      const addressEncodings = encode.mock.calls.filter(([value]) => value === BUILT_IN_ACP_REGISTRY_SOURCE_V1.url);
      expect(addressEncodings.length).toBeLessThanOrEqual(1);
    } finally {
      encode.mockRestore();
    }
  });

  it('retains the native Session id when the 0.2.29 record is brought into the owner layout', async () => {
    // cli-v0.2.29 (c239aa8416e): createSessionMetadata and createVendorResumeIdMetadataPublisher.
    const metadata = {
      path: '/work',
      host: 'machine',
      homeDir: '/home/example',
      happyHomeDir: '/home/example/.happier',
      happyLibDir: '/opt/happier',
      happyToolsDir: '/opt/happier/tools/unpacked',
      flavor: 'goose',
      acpTransportV1: { v: 1, provider: 'goose' },
      gooseSessionId: '20261229_7',
    };
    const converted = createSessionOwnerMetadataV1({ metadata }, 'stored');
    if (!converted.ok) throw new Error(JSON.stringify(converted.unsupportedFields));
    expect(converted.ownerMetadata.nativeSession?.nativeResumeIdentityV1).toEqual({
      v: 1, vendorResumeId: '20261229_7',
    });
    const source = BUILT_IN_REGISTRY_SOURCES_V1.find((entry) => entry.format === 'acp-registry')!;
    const unused = async (): Promise<never> => { throw new Error('Unexpected registry transport'); };
    const item = await acpRegistryAdapterV1.read({
      http: { getJson: async () => ({ ok: true, value: ACP_REGISTRY_V1_FIXTURE, fetchedAt: 1 }),
        getText: unused, getBytes: unused },
    }, { source, kind: 'agent', itemId: 'goose' });
    if (item.payload.kind !== 'agent') throw new Error('Missing Goose registry fixture');
    const installed = mapAcpRegistryAgentToDefinitionV1({
      agent: item.payload.agent,
      provenance: { sourceId: source.id, sourceUrl: source.url, format: 'acp-registry',
        itemId: item.summary.itemId, ref: { kind: 'version', version: item.payload.agent.version }, importedAt: 1 },
      nowMs: 1,
    });
    if (!installed.ok) throw new Error('Goose registry fixture could not be added');
    expect(converted.ownerMetadata.nativeSession?.runtimeDescriptorV1)
      .toEqual(buildConfiguredAcpAgentSelectionV1(installed.definition.id).runtimeDescriptorV1);
    expect(createSessionOwnerMetadataV1({ metadata })).toMatchObject({
      ok: false, unsupportedFields: expect.arrayContaining(['gooseSessionId']),
    });
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata });
    const projected = projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: converted.ownerMetadata });
    expect(createSessionOwnerMetadataV1({ metadata: projected }, 'stored')).toMatchObject({
      ok: true, ownerMetadata: { nativeSession: converted.ownerMetadata.nativeSession },
    });
  });
});
