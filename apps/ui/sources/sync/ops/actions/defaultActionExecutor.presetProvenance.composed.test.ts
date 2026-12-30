import { afterEach, expect, it } from 'vitest';
import { PROFILE_RECORD_READ_ROUTE_V1, ProfileRecordV1Schema, ProfileRowReadRequestV1Schema } from '@happier-dev/protocol/profiles/profileRecordV1';
import { SESSION_PRESET_BODY_VERSION } from '@happier-dev/protocol/profiles/v2/schema';
import { SessionSpawnNewMachineActionInputV2Schema } from '@happier-dev/protocol/sessions/creation/sessionSpawnNewInputV2';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { createAccountTokenForTests } from '@/dev/testkit/fixtures/accountToken';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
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

it.each([
    { capability: 'v1', protocolVersions: [1], expectedProvenance: { profileId: 'review-preset' } },
    { capability: 'v2', protocolVersions: [1, 2], expectedProvenance: { profileId: 'review-preset', profileRevision: { record: 17 } } },
    { capability: 'absent', protocolVersions: undefined, expectedProvenance: undefined },
])('starts with an opened Preset on a Machine with $capability start provenance', async ({ protocolVersions, expectedProvenance }) => {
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

    const record = ProfileRecordV1Schema.parse({
        v: 1, id: 'review-preset', enabled: true, secretBindings: {},
        definition: { kind: 'inline', profile: {
            v: SESSION_PRESET_BODY_VERSION, id: 'review-preset', name: 'Review', createdAt: 1, updatedAt: 23,
        } },
    });
    homes.answer(serverId, `POST ${PROFILE_RECORD_READ_ROUTE_V1}`, { select: raw => {
        const { id, includeTransferControl } = ProfileRowReadRequestV1Schema.parse(raw);
        const row = id === record.id
            ? { status: 'present', revision: 17, content: { t: 'plain', v: record } }
            : { status: 'absent' };
        return { body: includeTransferControl ? { row, transferControl: { status: 'absent' } } : row };
    } });

    const machineId = 'review-computer';
    let receivedProvenance: unknown;
    const boundary = await answerExternalActionAccountForHome(homes, serverId, {
        actionId: 'session.spawn_new', tokenEpoch: 0, machineId, requesterInvocation: 'optional',
        machine: protocolVersions ? {
            operationProtocolCapabilities: { sessionStartProvenance: { protocolVersions } },
            operationProtocolCapabilitiesRevision: 1,
        } : undefined,
        execute: (raw, { invocation }) => {
            const input = SessionSpawnNewMachineActionInputV2Schema.parse(raw);
            receivedProvenance = invocation?.sessionCreationDefaults?.startProvenance;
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
    const prepared = await executor.prepare('session.spawn_new', {
        creationKey: 'review-session-start', profileId: record.id,
        executionTarget: { serverId, machineId }, directory: { kind: 'path', path: '/review' },
        agentTarget: { kind: 'agent', identity: { pluginId: 'happier.agent.codex', localId: 'codex' } },
    }, { surface: 'ui', serverId, expectedAccountId: accountId });
    if (prepared.kind !== 'ready') throw new Error(`Session start did not prepare: ${JSON.stringify(prepared)}`);
    const result = await prepared.invocation.run();
    expect(result, JSON.stringify(result)).toMatchObject({ ok: true, result: { type: 'success', sessionId: 'review-session' } });

    if (expectedProvenance) expect(receivedProvenance).toMatchObject(expectedProvenance);
    else expect(receivedProvenance).toBeUndefined();
    if (expectedProvenance && !expectedProvenance.profileRevision) {
        expect(receivedProvenance).not.toHaveProperty('profileRevision');
    }
});
