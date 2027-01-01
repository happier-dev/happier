import { describe, expect, it } from 'vitest';

import * as metadataWriters from './metadataWriters.js';
import { resolvePermissionIntentFromSessionMetadata } from './metadataReaders.js';
import { AgentSessionConfigurationSnapshotV1Schema } from '@happier-dev/protocol/runtime/agentSessionConfigurationV1';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol/providers/ids';
import { snapshotSessionRolesAtSpawnV1, type SessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';
import { createSessionOwnerMetadataV1, parseSessionOwnerMetadataEnvelopeV1, projectSessionOwnerCompatibilityViewV1, projectSessionSharedMetadataV1, readSessionMessageCollectV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';

describe('metadataWriters', () => {
  it('reads only the applicable Account preference for Session birth memory', () => {
    let unrelatedReads = 0;
    let memoryReads = 0;
    const accountSettings = {
      get themePreference() {
        unrelatedReads++;
        return 'dark';
      },
      get memoryUseInNewSessions() {
        memoryReads++;
        return true;
      },
    };
    expect(metadataWriters.applyInitialSessionCreationFactsToMetadata({}, {
      accountSettings, memoryEnabled: false,
    }).work.memoryEnabled).toBe(false);
    expect(memoryReads).toBe(0);
    expect(metadataWriters.applyInitialSessionCreationFactsToMetadata({}, {
      accountSettings,
    }).work.memoryEnabled).toBe(true);
    expect(memoryReads).toBe(1);
    expect(unrelatedReads).toBe(0);
    expect(metadataWriters.applyInitialSessionCreationFactsToMetadata({}, {
      accountSettings: { memoryUseInNewSessions: 'true' },
    }).work.memoryEnabled).toBe(false);
  });

  it('keeps the model and its source chosen for a Session on another person\'s Machine, which cannot add them later', () => {
    const selection = { agentTargetKey: 'agent:happier.agent.opencode/opencode', providerConnectionId: 'pc_own', modelId: 'own-model' };
    const owner = createSessionOwnerMetadataV1({ metadata: metadataWriters.buildScopedSessionBirthMetadata('machine-shared', {
      directory: { kind: 'path', path: '/work/shared' }, modelSelection: { v: 1, updatedAt: 3, ref: selection },
    }) });
    expect(owner).toMatchObject({ ok: true, ownerMetadata: { runtime: { modelSelectionIntentV1: { v: 1, updatedAt: 3, selection } } } });
  });

  it.each(['managed', 'devcontainerWorkspace'] as const)('records the private folder of a %s start on another person\'s Machine', kind => {
    const owner = createSessionOwnerMetadataV1({ metadata: metadataWriters.buildScopedSessionBirthMetadata('machine-shared', { directory: { kind } }) });
    expect(owner).toMatchObject({ ok: true, ownerMetadata: { workspace: { sessionDirectoryV1: { v: 1, kind: 'managed' } } } });
  });

  it('keeps the Role a Session starts as on another person\'s Machine, without a copy of its text', () => {
    const roleOf = (start: { roleId?: string; initialSessionRolesV1?: SessionRolesV1 }) => {
      const owner = createSessionOwnerMetadataV1({ metadata: metadataWriters.buildScopedSessionBirthMetadata('machine-shared', {
        directory: { kind: 'path', path: '/work/shared' }, ...start }) });
      if (!owner.ok) throw new Error('Invalid birth metadata');
      return owner.ownerMetadata.work?.sessionRolesV1;
    };
    expect(roleOf({ roleId: 'role-dock-reader' })).toMatchObject({ roleId: 'role-dock-reader', sessionRoles: {} });
    expect(roleOf({})).toBeUndefined();
    // Started as a Crew, it keeps the members too: that Machine can't add them, and the person's app shows them from here.
    const crewStart = snapshotSessionRolesAtSpawnV1({ roleId: 'role-dock-reader', roles: {},
      crew: { source: { kind: 'account' }, rows: [{ rowId: 'builder', label: 'Builder', as: 'session', job: 'Fix blockers' }] },
      startedCrewRow: { rowId: 'lead', title: 'Release crew', job: 'Lead' } });
    expect(roleOf({ roleId: 'role-dock-reader', initialSessionRolesV1: crewStart })).toEqual(crewStart);
  });

  it.each(['read-only', 'yolo'] as const)('keeps the permission mode %s a Session starts in on another person\'s Machine', permissionMode => {
    const owner = createSessionOwnerMetadataV1({ metadata: metadataWriters.buildScopedSessionBirthMetadata('machine-shared', {
      directory: { kind: 'path', path: '/work/shared' }, permissionMode }) });
    if (!owner.ok) throw new Error('Invalid birth metadata');
    expect(resolvePermissionIntentFromSessionMetadata(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: { v: 1 }, ownerMetadata: owner.ownerMetadata })))
      .toEqual({ intent: permissionMode, updatedAt: expect.any(Number) });
  });

  it('keeps the Agent mode and options chosen for a Session on another person\'s Machine, as every message then carries them', () => {
    const chosenIn = (start: Omit<Parameters<typeof metadataWriters.buildScopedSessionBirthMetadata>[1], 'directory'>) => {
      const owner = createSessionOwnerMetadataV1({ metadata: metadataWriters.buildScopedSessionBirthMetadata('machine-shared', {
        directory: { kind: 'path', path: '/work/shared' }, ...start }) });
      if (!owner.ok) throw new Error('Invalid birth metadata');
      return metadataWriters.readSessionMessageChoices(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: { v: 1 }, ownerMetadata: owner.ownerMetadata }));
    };
    const configuration = AgentSessionConfigurationSnapshotV1Schema.parse({ mode: { value: 'plan', updatedAtMs: 4 }, model: { value: null, updatedAtMs: 0 },
      permissionIntent: { value: null, updatedAtMs: 0 }, options: { reasoning_effort: { value: 'high', updatedAtMs: 5 } } });
    const effort = { sessionConfigOptionOverridesV1: { overrides: { reasoning_effort: { value: 'high', updatedAt: 5 } } } };
    expect(chosenIn({ configuration })).toMatchObject({ sessionModeOverrideV1: { modeId: 'plan', updatedAt: 4 }, ...effort });
    expect(chosenIn({ configuration, agentModeId: 'build' })).toMatchObject({ sessionModeOverrideV1: { modeId: 'build' }, ...effort });
    expect(chosenIn({})).toEqual({});
  });

  it('names only the manager a Session starts under, never the one of the Session it was copied from', () => {
    const copied = { lastNotifiedManagerSessionId: 'manager-of-the-source' };
    const under = metadataWriters.applyInitialSessionCreationFactsToMetadata(copied, { manager: { sessionId: 'manager' } });
    expect(createSessionOwnerMetadataV1({ metadata: under })).toMatchObject({ ok: true,
      ownerMetadata: { cursors: { lastNotifiedManagerSessionId: 'manager' } } });
    expect(metadataWriters.applyInitialSessionCreationFactsToMetadata(copied, {})).not.toHaveProperty('lastNotifiedManagerSessionId');
  });

  it('leaves the choice to skip the upkeep out of the Session', () => {
    const identity = { createdAsBot: true, skipMemoryUpkeep: true } as const;
    const kept = metadataWriters.applyInitialSessionCreationFactsToMetadata(identity, { identity });
    expect(kept).toHaveProperty('createdAsBot', true);
    expect(kept).not.toHaveProperty('skipMemoryUpkeep');
  });

  it('records the receiving Session collection interval without a manager and preserves explicit Off at the next start', () => {
    const options = { sessionMessageCollect: { afterMinutes: 7 }, tellLeadWhenQuietAfterMs: 180_000 };
    const metadata = metadataWriters.buildCommittedLaunchMetadata({ options });
    const owner = createSessionOwnerMetadataV1({ metadata });
    expect(owner).toMatchObject({ ok: true, ownerMetadata: { runtime: {
      sessionMessageCollect: { afterMinutes: 7 }, tellLeadWhenQuietAfterMs: 180_000,
    } } });
    if (!owner.ok) throw new Error('Invalid birth metadata');
    const shared = projectSessionSharedMetadataV1({ metadata });
    expect(shared).not.toHaveProperty('sessionMessageCollect');
    const reopened = projectSessionOwnerCompatibilityViewV1({ sharedMetadata: shared, ownerMetadata: owner.ownerMetadata });
    expect(readSessionMessageCollectV1(reopened)).toBe(7);

    const facts = { sessionMessageCollect: { afterMinutes: null }, tellLeadWhenQuietAfterMs: 60_000 };
    const off = metadataWriters.applyInitialSessionCreationFactsToMetadata(reopened, facts);
    expect(off).toMatchObject({ sessionMessageCollect: { afterMinutes: null }, tellLeadWhenQuietAfterMs: 60_000 });
    expect(readSessionMessageCollectV1(off)).toBeNull();
    const freshWithoutChoice = metadataWriters.applyInitialSessionCreationFactsToMetadata(reopened, {});
    expect(freshWithoutChoice).not.toHaveProperty('sessionMessageCollect');
    expect(readSessionMessageCollectV1(freshWithoutChoice)).toBeNull();
  });

  it('reopens the collection interval in the requester owner record of a Session on another person’s Machine', () => {
    const start = { directory: { kind: 'path' as const, path: '/work/shared' }, sessionMessageCollect: { afterMinutes: 4 } };
    const metadata = metadataWriters.buildScopedSessionBirthMetadata('machine-shared', start);
    const owner = createSessionOwnerMetadataV1({ metadata });
    if (!owner.ok) throw new Error('Invalid birth metadata');
    const envelope = parseSessionOwnerMetadataEnvelopeV1(JSON.stringify({ t: 'plain', v: owner.ownerMetadata }));
    if (envelope?.t !== 'plain') throw new Error('Requester owner record did not open');
    expect(readSessionMessageCollectV1(envelope.v)).toBe(4);
  });

  it('writes the birth preference into private metadata using the mutable view binding', () => {
    const metadata = metadataWriters.buildCommittedLaunchMetadata({ options: { initialToolCalls: 'hidden' } });
    const owner = createSessionOwnerMetadataV1({ metadata });
    expect(owner).toMatchObject({ ok: true, ownerMetadata: { work: { viewPreferences: { toolCalls: 'hidden' } } } });
    expect(metadataWriters.applySessionStateUpdatesToMetadata(metadata, [{
      fieldId: 'view.transcriptToolCalls', value: 'shown',
    }])).toMatchObject({ work: { viewPreferences: { toolCalls: 'shown' } } });
  });

  it.each(['scoped', 'committed'] as const)('keeps %s Start settings private through a live Work change', kind => {
    const startSettingsApplied = { coordinationHelperQuietReport: { value: { afterMinutes: null }, source: 'request' as const } };
    const metadata = kind === 'scoped'
      ? metadataWriters.buildScopedSessionBirthMetadata('machine-shared', {
        directory: { kind: 'path', path: '/work/shared' }, startSettingsApplied,
      })
      : metadataWriters.buildCommittedLaunchMetadata({ options: { startSettingsApplied } });
    const updated = metadataWriters.applySessionStateUpdatesToMetadata(metadata, [{
      fieldId: 'view.transcriptToolCalls', value: 'shown',
    }]);
    const sharedMetadata = projectSessionSharedMetadataV1({ metadata: updated });
    const owner = createSessionOwnerMetadataV1({ metadata: updated });
    if (!owner.ok) throw new Error('Invalid birth metadata');

    expect(sharedMetadata).not.toHaveProperty('work');
    const view = projectSessionOwnerCompatibilityViewV1({ sharedMetadata, ownerMetadata: owner.ownerMetadata });
    expect(view.work).toMatchObject({ sessionStartSettingsV1: startSettingsApplied, viewPreferences: { toolCalls: 'shown' } });
    expect(metadataWriters.applyInitialSessionCreationFactsToMetadata(view, {}).work).not.toHaveProperty('sessionStartSettingsV1');
  });

  it('saves an effort chosen at the start as no older than its model', () => {
    const modelSelection = { v: 1 as const, updatedAt: 17, ref: { agentTargetKey: 'agent:happier.agent.codex/codex',
      providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'), modelId: 'unlisted-model' } };
    const birth = (updatedAt: number) => metadataWriters.buildCommittedLaunchMetadata({ options: { modelSelection,
      sessionConfigOptionOverrides: { v: 1, updatedAt, overrides: { reasoning_effort: { updatedAt, value: 'high' } } } } });
    expect(birth(1).sessionConfigOptionOverridesV1?.overrides.reasoning_effort).toEqual({ updatedAt: 17, value: 'high' });
    expect(birth(20).sessionConfigOptionOverridesV1?.overrides.reasoning_effort).toEqual({ updatedAt: 20, value: 'high' });
  });

  it('keeps the selected Team model source intact at Session birth', () => {
    const modelSelection = { v: 2 as const, updatedAt: 17, ref: { source: 'team_resource' as const,
      teamId: 'team-model-owner', resourceId: 'model-resource', expectedResourceRevision: 3,
      deliveryMode: 'direct' as const, agentTargetKey: 'agent:happier.agent.claude/claude', modelId: 'source-model' } };
    const metadata = metadataWriters.buildCommittedLaunchMetadata({ options: { modelSelection } });
    expect(metadata.modelSelectionIntentV2).toEqual(modelSelection);
    expect(metadata).not.toHaveProperty('modelSelectionIntentV1');
    const owner = createSessionOwnerMetadataV1({ metadata });
    expect(owner.ok).toBe(true);
    if (!owner.ok) throw new Error('Invalid Team model birth metadata');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: projectSessionSharedMetadataV1({ metadata }),
      ownerMetadata: owner.ownerMetadata }).modelSelectionIntentV2).toEqual(modelSelection);
  });
  it('retains creation approval provenance in private metadata and clears it on deliberate acceptance', () => {
    const metadata = metadataWriters.applyInitialSessionCreationFactsToMetadata({}, {
      approvalProfileId: 'team-profile', approvalProfileTeamOrGroupDerived: true,
    });
    const owner = createSessionOwnerMetadataV1({ metadata });
    expect(owner.ok).toBe(true);
    if (!owner.ok) throw new Error('Invalid owner metadata');
    expect(owner.ownerMetadata.runtime).toMatchObject({ approvalProfileId: 'team-profile',
      approvalProfileTeamOrGroupDerived: true });
    const captured = projectSessionOwnerCompatibilityViewV1({
      sharedMetadata: projectSessionSharedMetadataV1({ metadata }), ownerMetadata: owner.ownerMetadata,
    });
    expect(captured.approvalProfileTeamOrGroupDerived).toBe(true);
    const accepted = metadataWriters.applySessionStateUpdatesToMetadata(captured, [{
      fieldId: 'intent.approvalProfileId', value: 'team-profile',
    }]);
    expect(accepted).toMatchObject({ approvalProfileId: 'team-profile', approvalProfileTeamOrGroupDerived: false });
    expect(metadataWriters.applySessionStateUpdatesToMetadata(accepted, [{
      fieldId: 'intent.approvalProfileId', value: 'team-profile',
    }])).toBe(accepted);
  });
  it('retains an admitted native sandbox choice through birth metadata and its strict owner envelope', () => {
    const metadata = metadataWriters.applyInitialSessionCreationFactsToMetadata({}, { nativeSandbox: 'off' });
    const owner = createSessionOwnerMetadataV1({ metadata });
    expect(owner.ok).toBe(true);
    if (!owner.ok) throw new Error('Invalid owner metadata');
    expect(owner.ownerMetadata.runtime?.nativeSandbox).toBe('off');
    expect(projectSessionOwnerCompatibilityViewV1({ sharedMetadata: projectSessionSharedMetadataV1({ metadata }),
      ownerMetadata: JSON.parse(JSON.stringify(owner.ownerMetadata)) }).nativeSandbox).toBe('off');
    expect(metadataWriters.applyInitialSessionCreationFactsToMetadata(metadata, {})).not.toHaveProperty('nativeSandbox');
  });
  it('applies and clears only the private Session voice preference through the registered binding', () => {
    const preference = { providerContributionId: 'happier.voice.xai/realtime', settingFieldPath: 'voice', value: { kind: 'custom', id: 'my-voice' } };
    const metadata = { work: { memoryEnabled: false, sessionRolesV1: { overrides: {}, sessionRoles: {}, notes: 'Keep' } }, provider: 'unchanged' };
    const next = metadataWriters.applySessionStateUpdatesToMetadata(metadata, [{ fieldId: 'intent.voicePreference', value: preference }]);
    expect(next).toMatchObject({ ...metadata, work: { ...metadata.work, voicePreference: preference } });
    expect(metadataWriters.applySessionStateUpdatesToMetadata(next, [{ fieldId: 'intent.voicePreference', value: null }])).toEqual(metadata);
  });
  it('applies final backend launch session-state updates through canonical metadata bindings', () => {
    const applySessionStateUpdatesToMetadata = (
      metadataWriters as Readonly<Record<string, unknown>>
    ).applySessionStateUpdatesToMetadata;

    expect(typeof applySessionStateUpdatesToMetadata).toBe('function');
    if (typeof applySessionStateUpdatesToMetadata !== 'function') return;

    const metadata = applySessionStateUpdatesToMetadata(
      { existing: true },
      [
        {
          fieldId: 'identity.runtimeDescriptor',
          value: {
            v: 1,
            agentId: 'codex',
            provider: {
              backendMode: 'appServer',
              providerSessionId: 'vendor-parent-1',
            },
          },
        },
        {
          fieldId: 'identity.providerSessionId',
          value: 'vendor-child-1',
        },
        {
          fieldId: 'intent.permissionMode',
          value: {
            v: 1,
            permissionMode: 'plan',
            updatedAt: 123,
          },
        },
      ],
    );

    expect(metadata).toMatchObject({
      existing: true,
      codexSessionId: 'vendor-child-1',
      permissionMode: 'plan',
      permissionModeUpdatedAt: 123,
    });
  });
});
