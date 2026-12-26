import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentDetailV1, createDeploymentTargetLinkHeaderV1 } from '@happier-dev/deployments/testing/v1';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeploymentReadTransport } from './deploymentReadTransport';

// The Action transport to the computer is the boundary here; the health owner beneath it stays real.
const readObservation = vi.fn();
vi.mock('./deploymentActions', async importOriginal => ({ ...await importOriginal<typeof import('./deploymentActions')>(),
    createDeploymentActions: () => ({ readObservation }) }));

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let serverId: string;
beforeEach(async () => {
    await homes.reset();
    readObservation.mockReset();
    serverId = await homes.addHome({ name: 'Platform', serverUrl: 'https://platform-health.test',
        serverIdentityId: 'srv_platform_health', accountId: 'account', currentAccount: true, active: false });
});
afterEach(async () => { await homes.reset(); });

function open(activeDeploymentId?: string, lifetime?: Parameters<typeof createDeploymentReadTransport>[0]) {
    const link = createDeploymentTargetLinkHeaderV1({ targetKind: 'railway', machines: [], members: [], activeDeploymentId,
        source: { kind: 'plugin', contribution: { pluginId: 'happier.deploy.railway', localId: 'runtime' } } });
    const detail = createDeploymentEnvironmentDetailV1({ environment: createDeploymentEnvironmentHeaderV1({ serverId, runtimeTargetLinkId: link.id }),
        targetLinks: [{ targetLink: link }] });
    const scope = { serverId, accountId: 'account' };
    const abort = new AbortController();
    const publish = vi.fn();
    createDeploymentReadTransport(lifetime ?? { scope, isCurrent: () => true, onRetire: () => ({ dispose() {} }) }).observeEnvironmentHealth!(scope,
        { ...detail, runtimeTargetLink: link, builtInUrls: null, memberVersions: {}, secretRevisions: [] }, publish, { signal: abort.signal });
    return { link, environmentId: detail.environment.id, publish, close: () => abort.abort() };
}

it('says a platform app is down when the page opens after its serving version crashed', async () => {
    readObservation.mockResolvedValue({ ok: true, receipt: { providerDeploymentId: 'native', liveState: 'failed' } });
    const page = open('serving');
    try {
        await vi.waitFor(() => expect(page.publish).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ready' }),
            expect.objectContaining({ status: 'down', n: 0 })));
        expect(readObservation.mock.calls.map(([input]) => input)).toEqual([
            { environmentId: page.environmentId, targetLinkId: page.link.id, deploymentId: 'serving', live: true }]);
    } finally { page.close(); }
});

it('shows a platform crash while the Home saved checks are still loading', async () => {
    let finishChecks!: () => void;
    const checksPending = new Promise<void>(resolve => { finishChecks = resolve; });
    const path = '/v3/automations/query?hostedWorkflowSite=1';
    homes.answer(serverId, `POST ${path}`, { respondAfter: checksPending });
    readObservation.mockResolvedValue({ ok: true, receipt: { providerDeploymentId: 'native', liveState: 'failed' } });
    const page = open('serving');
    try {
        await vi.waitFor(() => {
            expect(readObservation).toHaveBeenCalledTimes(1);
            expect(homes.requestsFor(path).length).toBeGreaterThan(0);
        });
        await vi.waitFor(() => expect(page.publish).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ready' }),
            expect.objectContaining({ status: 'down', n: 0 })));
    } finally { finishChecks(); page.close(); }
});

it.each([
    ['the platform still runs it', async () => ({ ok: true, receipt: { providerDeploymentId: 'native', liveState: 'succeeded' } })],
    ['the platform could not be read', async () => { throw Object.assign(new Error('offline'), { code: 'machine_unavailable' }); }],
])('keeps the health unchecked when %s', async (_name, answer) => {
    readObservation.mockImplementation(answer);
    const page = open('serving');
    try {
        await vi.waitFor(() => expect(readObservation).toHaveBeenCalledTimes(1));
        await vi.waitFor(() => expect(page.publish).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'ready' }),
            expect.objectContaining({ status: 'unknown' })));
    } finally { page.close(); }
});

it('asks the platform once for two parts of one page and keeps the read while one of them stays', async () => {
    let answer!: (value: unknown) => void;
    readObservation.mockImplementation(() => new Promise(resolve => { answer = resolve; }));
    const lifetime = { scope: { serverId, accountId: 'account' }, isCurrent: () => true, onRetire: () => ({ dispose() {} }) };
    const first = open('serving', lifetime);
    const second = open('serving', lifetime);
    try {
        first.close();
        answer({ ok: true, receipt: { providerDeploymentId: 'native', liveState: 'failed' } });
        await vi.waitFor(() => expect(second.publish).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ status: 'down' })));
        expect(readObservation).toHaveBeenCalledTimes(1);
    } finally { second.close(); }
});

it('asks the platform nothing before a version serves', async () => {
    const page = open();
    try {
        await vi.waitFor(() => expect(page.publish).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ status: 'unknown' })));
        expect(readObservation).not.toHaveBeenCalled();
    } finally { page.close(); }
});
