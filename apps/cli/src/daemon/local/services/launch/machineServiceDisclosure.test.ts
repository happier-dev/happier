import { expect, it, vi } from 'vitest';
import { readSettingsWithServerProfileObservations, type Settings } from '@/persistence';
import { selectVisibleMachineProjectServices } from './machineServiceDisclosure';
import { requesterActionContext, type RequesterAccountActionContext } from '@/daemon/sessionEncryption/requesterAccountActionContext';
import type { ActionExecutorContext } from '@happier-dev/protocol';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createProjectAccountRowCipherV1 } from '@happier-dev/protocol/projects/projectAccountRowCipherV1';

vi.mock('@/persistence', async importOriginal => ({
    ...await importOriginal<typeof import('@/persistence')>(),
    readSettingsWithServerProfileObservations: vi.fn(),
}));

const target = { serverId: 'srv_owner_home', machineId: 'machine' };
const profile = (id: string, homeServerIdentityId: string): NonNullable<Settings['servers']>[string] => {
    const url = `https://${id}.example.test`;
    return {
        id, name: id, serverUrl: url, webappUrl: url, createdAt: 1, updatedAt: 1,
        homeConnectionDescriptor: { v: 1, homeServerIdentityId, canonicalServerUrl: url, revision: 1,
            endpoints: [{ kind: 'https', url }] },
    };
};
const service = (index: number, serverId: string) => ({
    kind: 'environment' as const, machineId: target.machineId, serverId, environmentId: `environment-${index}`,
    serviceId: `service-${index}`, isCurrent: () => true, retirementSignal: new AbortController().signal,
});

it('discloses infrastructure history using dispatch-admitted Machine custody without a signed Action root', async () => {
    const { bindMachineResourceRpcAdmission } = await import('@/rpc/handlers/machineResourceRpcAdmission');
    const infrastructure = { kind: 'infrastructure' as const, ...target, serviceId: 'caddy',
        isCurrent: () => true, retirementSignal: new AbortController().signal };
    const identity = { ...target, installationId: 'installation', custodianAccountId: 'owner' };
    const request = (actorAccountId: string) => {
        const admitted = bindMachineResourceRpcAdmission({ request: { machineId: target.machineId }, readTarget: () => identity,
            context: { signal: new AbortController().signal, machineAdmission: { ...identity, actorAccountId,
                role: 'manage', encryptionMode: 'plain' } } });
        return { requesterAccountId: admitted.accountId, machineAdmission: admitted };
    };
    await expect(selectVisibleMachineProjectServices(target, [infrastructure], request('owner'))).resolves.toEqual([infrastructure]);
    await expect(selectVisibleMachineProjectServices(target, [infrastructure], request('guest'))).resolves.toEqual([]);
});

it('discloses infrastructure only to the current custodian of the exact Machine', async () => {
    const infrastructure = { kind: 'infrastructure' as const, ...target, serviceId: 'caddy',
        isCurrent: () => true, retirementSignal: new AbortController().signal };
    function request(accountId: string, machineId: string, current: boolean) {
        // The signed Home binding and its retained currentness are the admission boundary.
        const authorization = ExternalActionExecutionAuthorizationV1Schema.parse({ v: 1, token: 'home-fixture', binding: {
            accountId, custodianAccountId: 'owner', authentication: { kind: 'terminal', tokenEpoch: 1 }, accountEncryptionMode: 'plain',
            serverIdentityId: target.serverId, machineId, installationId: 'installation', actionId: 'machines.services.list',
            requestId: 'fixture-list', requestEnvelopeDigest: 'a'.repeat(43), target: { kind: 'machine', machineId },
        } });
        const requester = { authorization, isCustodyCurrent: async () => current, savedSecretOperationContext: undefined };
        const projection = { accountId, serverId: target.serverId, accountEncryptionMode: 'plain' as const,
            projectAccountRowCipher: createProjectAccountRowCipherV1({ mode: 'plain', material: null, randomBytes: size => new Uint8Array(size) }),
            isCurrent: async () => current, readArtifact: async () => { throw new Error('No artifact read'); },
            [requesterActionContext]: requester as unknown as RequesterAccountActionContext };
        const context: ActionExecutorContext = { surface: 'cli', authority: 'present_user', serverId: target.serverId,
            externalActionExecutionAuthorization: { ...authorization, requesterAccountProjection: projection } };
        return { requesterAccountId: accountId, context };
    }
    await expect(selectVisibleMachineProjectServices(target, [infrastructure], request('owner', target.machineId, true)))
        .resolves.toEqual([infrastructure]);
    for (const denied of [request('guest', target.machineId, true), request('owner', 'other-machine', true), request('owner', target.machineId, false)]) {
        await expect(selectVisibleMachineProjectServices(target, [infrastructure], denied)).resolves.toEqual([]);
    }
});

it('admits the Home aliases and Environment set once for a Machine list across 500 rows', async () => {
    const servers = { owner: profile('owner', target.serverId), other: profile('other', 'srv_other_home') };
    const settings = vi.mocked(readSettingsWithServerProfileObservations);
    settings.mockReset().mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true, servers });
    const owned = Array.from({ length: 500 }, (_, index) => service(index, 'owner'));
    const admitted = owned.slice(1);
    const canReadEnvironments = vi.fn(async (ids: readonly string[]) => new Set(ids.slice(1)));

    const visible = await selectVisibleMachineProjectServices(target, [
        service(501, 'other'), ...owned, service(502, 'unknown'),
    ], { canReadEnvironments });

    expect(visible).toEqual(admitted);
    expect(canReadEnvironments.mock.calls).toEqual([[
        owned.map(row => row.environmentId),
    ]]);
    expect(settings, 'read the Home profile snapshot once for the admitted list').toHaveBeenCalledTimes(1);

    settings.mockClear();
    const exact = service(503, target.serverId);
    await expect(selectVisibleMachineProjectServices(target, [exact], {
        canReadEnvironments: async ids => new Set(ids),
    })).resolves.toEqual([exact]);
    expect(settings, 'exact Home identity needs no profile snapshot').not.toHaveBeenCalled();

    const otherAlias = profile('duplicate', target.serverId);
    settings.mockResolvedValue({ schemaVersion: 6, onboardingCompleted: true, servers: { ...servers, duplicate: otherAlias } });
    canReadEnvironments.mockClear();
    await expect(selectVisibleMachineProjectServices(target, owned, { canReadEnvironments })).resolves.toEqual([]);
    expect(canReadEnvironments, 'ambiguous Home aliases cannot reach Environment disclosure').not.toHaveBeenCalled();
});
