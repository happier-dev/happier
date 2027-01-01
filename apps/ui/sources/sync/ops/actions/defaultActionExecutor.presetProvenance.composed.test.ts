import { afterEach, expect, it } from 'vitest';
import { resolveActionApprovalRouting } from '@happier-dev/protocol/actions/actionApprovalPolicy';
import { normalizeActionsSettingsV1 } from '@happier-dev/protocol/actions/actionSettings';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { bindApprovalProfileV1 } from '@happier-dev/protocol/actions/approvalProfileArtifactV1';
import { ASK_ME_APPROVAL_PROFILE_ID, buildAskMeApprovalProfileIdV1, withApprovalInvolvementV1 } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { PROFILE_RECORD_READ_ROUTE_V1, ProfileRecordV1Schema, ProfileRowReadRequestV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import type { ExternalActionRequesterInvocationV1 } from '@happier-dev/protocol/sessions/creation/sessionRequesterBootstrapV1';
import { projectSessionSpawnNewActionAuthoringInputV2, SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { resolveManagedSessionDefaults } from '@happier-dev/protocol/teams/managedDefaults';
import { buildNewSessionAuthoringDraftFromResolvedInputs, buildSessionSpawnNewInputV2FromAuthoringDraft } from '@/components/sessions/authoring/draft/sessionAuthoringDraftAdapters';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { teamPolicyFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
await loadSyncSingletonForTests();
const { createDefaultActionExecutor } = await import('./defaultActionExecutor');

afterEach(async () => { await standardCleanup(); await homes.reset(); });

const agentTarget = { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } } as const;
const machineId = 'review-computer';

/** The App opens the Home's own record and hands the start to the Machine; only the Home and the Machine are stand-ins. */
async function startOnMachine(params: Readonly<{
    protocolVersions?: number[];
    settings?: Record<string, unknown>;
    teamProfileId?: string;
    request: (executionTarget: { serverId: string; machineId: string }) => Record<string, unknown>;
}>) {
    const accountId = 'preset-owner';
    const serverIdentityId = 'srv_preset_birth';
    const credentials = { token: createAccountTokenForTests(accountId, { currentAccount: true }) };
    const serverId = await homes.addHome({
        name: 'Preset Home', serverUrl: 'https://preset-birth.test', accountId, serverIdentityId,
        accountEncryptionMode: 'plain', currentAccount: true, credentials,
    });
    const features = createRootLayoutFeaturesResponse({ capabilities: { serverIdentity: { serverIdentityId } } });
    homes.answer(serverId, '/v1/features', { body: features });
    homes.answer(serverId, '/v1/features/authenticated', { body: features });
    if (params.teamProfileId) homes.answer(serverId, '/v1/teams/get', { body: teamSummaryFixture({ id: 'team',
        policy: teamPolicyFixture({ managedDefaults: { team: { approvalProfileId: params.teamProfileId }, groups: {} } }) }) });

    const record = ProfileRecordV1Schema.parse({
        v: 1, id: 'review-preset', enabled: true, secretBindings: {},
        definition: { kind: 'inline', profile: {
            v: SESSION_PRESET_BODY_VERSION, id: 'review-preset', name: 'Review', createdAt: 1, updatedAt: 23,
            ...(params.settings ? { settings: params.settings } : {}),
        } },
    });
    homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { select: raw => {
        const { id, includeTransferControl } = ProfileRowReadRequestV1Schema.parse(raw);
        const row = id === record.id
            ? { status: 'present', revision: 17, content: { t: 'plain', v: record } }
            : { status: 'absent' };
        return { body: includeTransferControl ? { row, transferControl: { status: 'absent' } } : row };
    } });

    type Received = Readonly<{
        input: ReturnType<typeof SessionSpawnNewMachineActionInputV2Schema.parse>;
        defaults: ExternalActionRequesterInvocationV1['sessionCreationDefaults'];
    }>;
    const received: Received[] = [];
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'session.spawn_new', tokenEpoch: 0, machineId, requesterInvocation: 'optional',
        machine: params.protocolVersions ? {
            operationProtocolCapabilities: { sessionStartProvenance: { protocolVersions: params.protocolVersions } },
            operationProtocolCapabilitiesRevision: 1,
        } : undefined,
        execute: (raw, { invocation }) => {
            const input = SessionSpawnNewMachineActionInputV2Schema.parse(raw);
            received.push({ input, defaults: invocation?.sessionCreationDefaults });
            return {
                type: 'success', sessionId: 'review-session', disposition: 'created', executionTarget: input.executionTarget,
                organizationPlacement: { sectionId: null, tagIds: [] }, initialInput: { status: 'notRequested' },
            };
        },
    });
    await publishMachineInventoryForTest({ serverId, accountId }, [
        createHydratedPlainMachineFixture({ id: machineId, accountId, machine: boundary.machineProjection }),
    ]);

    const executor = createDefaultActionExecutor();
    const prepared = await executor.prepare('session.spawn_new', params.request({ serverId, machineId }),
        { surface: 'ui', serverId, expectedAccountId: accountId });
    if (prepared.kind !== 'ready') throw new Error(`Session start did not prepare: ${JSON.stringify(prepared)}`);
    const result = await prepared.invocation.run();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'review-session' } });
    expect(received).toHaveLength(1);
    return received[0]!;
}

const withPreset = (executionTarget: { serverId: string; machineId: string }) => ({
    creationKey: 'review-session-start', profileId: 'review-preset',
    executionTarget, directory: { kind: 'path', path: '/review' }, agentTarget,
});

it.each([
    { capability: 'v1', protocolVersions: [1], expectedProvenance: { profileId: 'review-preset' } },
    { capability: 'v2', protocolVersions: [1, 2], expectedProvenance: { profileId: 'review-preset', profileRevision: { record: 17 } } },
    { capability: 'absent', protocolVersions: undefined, expectedProvenance: undefined },
])('starts with an opened Preset on a Machine with $capability start provenance', async ({ protocolVersions, expectedProvenance }) => {
    const receivedProvenance = (await startOnMachine({ protocolVersions, request: withPreset })).defaults?.startProvenance;

    if (expectedProvenance) expect(receivedProvenance).toMatchObject(expectedProvenance);
    else expect(receivedProvenance).toBeUndefined();
    if (expectedProvenance && !expectedProvenance.profileRevision) {
        expect(receivedProvenance).not.toHaveProperty('profileRevision');
    }
});

it.each([
    { from: 'New Session', teamProfileId: undefined },
    { from: 'New Session', teamProfileId: 'team-policy' },
    { from: 'a Preset', teamProfileId: undefined },
    { from: 'a Preset', teamProfileId: 'team-policy' },
])('asks before a write when $from says Ask me, Team profile $teamProfileId', async ({ from, teamProfileId }) => {
    const preset = from === 'a Preset';
    const primaryTeamId = teamProfileId ? 'team' : null;
    const { input, defaults } = await startOnMachine({
        teamProfileId, settings: preset ? { approvalInvolvement: 'ask' } : undefined,
        request: executionTarget => preset ? { ...withPreset(executionTarget), primaryTeamId }
            // What the New Session screen submits: its own draft, through its own two builders.
            : projectSessionSpawnNewActionAuthoringInputV2(buildSessionSpawnNewInputV2FromAuthoringDraft({
                draft: buildNewSessionAuthoringDraftFromResolvedInputs({
                    executionTarget: { kind: 'machine', target: executionTarget }, directory: '/review', prompt: '',
                    agentTarget, connectedServices: null, primaryTeamId, startSettings: { approvalInvolvement: 'ask' },
                }), creationKey: 'new-session-start', permissionMode: 'default', configurationUpdatedAtMs: 1,
            })),
    });

    // The Machine gets the level itself. A Team profile stays with the Team's own defaults, so the Machine still sees whose it is.
    expect(input.startSettings).toEqual({ approvalInvolvement: 'ask' });
    expect(input.approvalProfileId).toBe(teamProfileId ? undefined : ASK_ME_APPROVAL_PROFILE_ID);
    expect(input.permissionMode).toBe('default');

    const inherited = defaults && resolveManagedSessionDefaults({ ...defaults.context, agentTargetKey: '' }).approvalProfileId.value;
    expect(inherited ?? undefined).toBe(teamProfileId);
    const approvalProfileId = input.approvalProfileId ?? withApprovalInvolvementV1(inherited, 'ask');
    expect(approvalProfileId).toBe(buildAskMeApprovalProfileIdV1(teamProfileId));
    // The Team's own profile doesn't name this write, so only Ask me makes it ask.
    const actionId = 'session.status.set_reason';
    const catalog = teamProfileId ? [{ id: teamProfileId, profile: { id: teamProfileId, name: 'Team' } }] : [];
    const asks = (id: string | null) => resolveActionApprovalRouting({
        actionId, spec: getActionSpec(actionId), settings: normalizeActionsSettingsV1(undefined),
        context: { surface: 'agent', authority: 'account_automation', approvalProfileId: id, approvalProfile: bindApprovalProfileV1(catalog, id) },
    }).required;
    expect([asks(teamProfileId ?? null), asks(approvalProfileId)]).toEqual([false, true]);
});

it.each(['New Session', 'a Preset'] as const)('gives the Machine the mode of Run on its own for another Agent when %s says so', async from => {
    const cursor = { kind: 'agent', identity: { pluginId: 'happier.agent.cursor', localId: 'cursor' } } as const;
    const settings = { approvalInvolvement: 'own' };
    const { input } = await startOnMachine({
        settings: from === 'a Preset' ? settings : undefined,
        request: executionTarget => ({ ...withPreset(executionTarget), agentTarget: cursor,
            ...(from === 'New Session' ? { profileId: undefined, startSettings: settings } : {}) }),
    });
    expect(input).toMatchObject({ agentTarget: cursor, permissionMode: 'safe-yolo' });
    expect(input.approvalProfileId).toBeUndefined();
});
