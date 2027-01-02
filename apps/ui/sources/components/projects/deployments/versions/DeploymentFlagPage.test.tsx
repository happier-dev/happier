import * as React from 'react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEPLOYMENT_VERSION_ONLY_US_OPEN_HTTP_PATH_V1 } from '@happier-dev/protocol/deployments/deploymentVersionsV1';

import { createScmNetworkTestHarness } from '@/hooks/session/sourceControl/scmNetworkTestHarness';

const modal = await vi.hoisted(async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock());
vi.mock('@/modal', () => modal.module);
// The system's browser.
const { open } = vi.hoisted(() => ({ open: vi.fn(async (_url: string) => true) }));
vi.mock('@/utils/url/openExternalUrl', () => ({ openExternalUrl: open }));

const harness = await createScmNetworkTestHarness();
const { act, renderScreen, standardCleanup } = await import('@/dev/testkit');
const { createVisitorChange, createVisitorVersion, createVisitorVersionActions, VISITOR_VERSIONS_NOW } = await import('@/dev/testkit/fixtures/visitorVersionsFixtures');
const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
    await import('@/sync/domains/scope/serverCredentialAccountScope');
const { createHydratedPlainMachineFixture, createMachineMetadataFixture } = await import('@/dev/testkit/fixtures/machineFixtures');
const { t } = await import('@/text');
const { DeploymentFlagPage } = await import('./DeploymentFlagPage');

beforeEach(async () => { modal.spies.alert.mockClear(); open.mockClear(); await harness.reset(); });
afterEach(standardCleanup);
afterAll(() => harness.dispose());

it('opens the page with the address the Home gave for this person, and says it when that failed', async () => {
    const scope = await resolveServerCredentialAccountScope(harness.serverId);
    if (scope.kind !== 'bound') throw new Error('Expected the signed-in Home');
    const lifetime = captureServerCredentialAccountScopeLifetime(scope);
    if (!lifetime) throw new Error('Expected the signed-in Home');
    const version = createVisitorVersion({ audience: { us: true, people: [], groups: [], share: 0 } });
    const path = DEPLOYMENT_VERSION_ONLY_US_OPEN_HTTP_PATH_V1.replace(':environmentId', version.environmentId);
    let known = false;
    harness.network.setHttpResponder(async (input, init) => {
        if (new URL(String(input)).pathname !== path) return null;
        const { url } = JSON.parse(String(init?.body)) as { url: string };
        return known ? Response.json({ url: `${url}#known` }) : Response.json({ error: 'not_found' }, { status: 404 });
    });
    const nothing = () => {};
    const screen = await renderScreen(<DeploymentFlagPage lifetime={lifetime} projectSourceId="site-project" demand={{ mounted: true, visible: true, focused: true }} counted={false} collectorMachineId={null} pageAddress="https://shop.example.test/" change={createVisitorChange({ environments: [version] })}
        environmentId={version.environmentId} actions={createVisitorVersionActions()} nowMs={VISITOR_VERSIONS_NOW} onBack={nothing} onSelectEnvironment={nothing} onOpenTest={nothing} onOpenApproval={nothing} />);
    await screen.pressByTestIdAsync('visitor-flag.openPage');
    await act(async () => { await vi.waitFor(() => expect(modal.spies.alert).toHaveBeenCalledWith(t('visitorVersions.openToLook'), t('visitorVersions.pageNotOpened'))); });
    expect(open).not.toHaveBeenCalled();
    known = true;
    await screen.pressByTestIdAsync('visitor-flag.openPage');
    await act(async () => { await vi.waitFor(() => expect(open.mock.calls[0]?.[0]).toBe('https://shop.example.test/#known')); });
    expect(modal.spies.alert).toHaveBeenCalledTimes(1);
});

it('names the computer that keeps the numbers when a step can’t go on by itself, and says only that it is one while it has no name', async () => {
    const scope = await resolveServerCredentialAccountScope(harness.serverId);
    if (scope.kind !== 'bound') throw new Error('Expected the signed-in Home');
    const lifetime = captureServerCredentialAccountScopeLifetime(scope);
    if (!lifetime) throw new Error('Expected the signed-in Home');
    const { serverId, accountId } = lifetime.scope;
    harness.storage.setState({ machineListStatusByServerId: { [serverId]: 'idle' }, machineListByServerId: { [serverId]: [createHydratedPlainMachineFixture({ id: 'collector', accountId,
        machine: { metadata: createMachineMetadataFixture({ displayName: 'Studio Mac' }) } })] } });
    const version = createVisitorVersion({ audience: { us: true, people: [], groups: [], share: 0 } });
    const environment = version.environmentName;
    const failure = { ok: false, errorCode: 'deployment_conflict', error: 'deployment_conflict' } as const;
    const actions = { ...createVisitorVersionActions(), setAudience: async () => ({ status: 'refused', reason: 'stepCheckAway', code: failure.errorCode, failure } as const) };
    const nothing = () => {};
    const page = (collectorMachineId: string | null) => <DeploymentFlagPage lifetime={lifetime} projectSourceId="site-project" demand={{ mounted: true, visible: true, focused: true }} counted={collectorMachineId !== null} collectorMachineId={collectorMachineId}
        pageAddress={null} change={createVisitorChange({ environments: [version] })} environmentId={version.environmentId} actions={actions} nowMs={VISITOR_VERSIONS_NOW} onBack={nothing} onSelectEnvironment={nothing} onOpenTest={nothing} onOpenApproval={nothing} />;
    for (const [collector, words] of [
        ['collector', t('visitorVersions.stepCheckOnComputer', { environment, computer: 'Studio Mac' })],
        ['unknown', t('visitorVersions.stepCheckOnSomeComputer', { environment })],
        [null, t('visitorVersions.stepCheckAway', { environment })],
    ] as const) {
        const screen = await renderScreen(page(collector));
        await screen.pressByTestIdAsync('visitor-flag.apply');
        expect(screen.getTextContent(screen.findByTestId('visitor-versions.effect')!)).toBe(words);
        await screen.unmount();
    }
});
