import * as React from 'react';
import { afterAll, afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DeploymentVersionDraftDesignLinkV1Schema } from '@happier-dev/protocol/deployments/deploymentVersionsV1';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import type { PluginSurfaceDestinationNavigationBinding } from '@/components/plugins/surfaces/pluginSurfaceDestinationNavigation';

import { createScmNetworkTestHarness } from '@/hooks/session/sourceControl/scmNetworkTestHarness';

const { push } = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock('@/components/appShell/workspace/destinationRoute', () => ({ useRouter: () => ({ push }) }));
// The system's clipboard.
const { write } = vi.hoisted(() => ({ write: vi.fn(async (_text: string) => true) }));
vi.mock('expo-clipboard', () => ({ setStringAsync: write }));

const harness = await createScmNetworkTestHarness();
const { act, renderScreen, standardCleanup } = await import('@/dev/testkit');
const { createVisitorChanges, createVisitorReading, createVisitorTestDates, createVisitorVersionActions, VISITOR_VERSIONS_NOW } = await import('@/dev/testkit/fixtures/visitorVersionsFixtures');
const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } =
    await import('@/sync/domains/scope/serverCredentialAccountScope');
const { readPresentationNotice, retirePresentationNotice } = await import('@/components/sessions/presentation/presentationNotices');
const { readDeploymentInsightsPath } = await import('../deploymentInsightsNavigation');
const { PluginSurfaceDestinationNavigationBindingProvider } = await import('@/components/plugins/surfaces/pluginSurfaceDestinationNavigation');
const { Modal } = await import('@/modal');
const { t } = await import('@/text');
const { DeploymentTestPage } = await import('./DeploymentTestPage');

beforeEach(async () => { push.mockClear(); write.mockClear(); retirePresentationNotice(); await harness.reset(); });
afterEach(standardCleanup);
afterAll(() => harness.dispose());

it('opens where a test was made, each design in its own Home, without asking for the pull request', async () => {
    const signedIn = await resolveServerCredentialAccountScope(harness.serverId);
    if (signedIn.kind !== 'bound') throw new Error('Expected the signed-in Home');
    const lifetime = captureServerCredentialAccountScopeLifetime(signedIn);
    if (!lifetime) throw new Error('Expected the signed-in Home');
    const change = createVisitorChanges()[1]!;
    const built = change.environments[0]!.choices.find((choice) => !choice.original)!;
    const version = { ...change.environments[0]!, links: {
        session: { id: 's1' }, pullRequest: { url: 'https://github.com/acme/repo/pull/42', providerId: 'github' },
        designs: [{ versionId: built.id, ref: { serverId: 'srv_design_home', artifactId: 'design-offer' }, revision: { headerVersion: 2, bodyVersion: 3 } }],
    } };
    const nothing = () => {};
    const screen = await renderScreen(<DeploymentTestPage lifetime={lifetime} projectSourceId="site-project" demand={{ mounted: true, visible: true, focused: true }}
        change={change} version={version} actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW}
        onBack={nothing} onStart={nothing} onTurnOnInsights={nothing} onOpenApproval={nothing} />);
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)); });
    await screen.pressByTestIdAsync(`visitor-links.design.${built.id}`);
    expect(push).toHaveBeenLastCalledWith('/artifacts/design-offer?serverId=srv_design_home&bodyVersion=3');
    await screen.pressByTestIdAsync('visitor-links.session');
    expect(push.mock.lastCall?.[0]).toContain('/session/s1');
    expect(harness.network.requests.filter((request) => request.method === RPC_METHODS.SCM_PULL_REQUEST_GET)).toEqual([]);
});

it('opens a saved visitor design Built at the frame chosen for that version', async () => {
    const signedIn = await resolveServerCredentialAccountScope(harness.serverId);
    if (signedIn.kind !== 'bound') throw new Error('Expected the signed-in Home');
    const lifetime = captureServerCredentialAccountScopeLifetime(signedIn);
    if (!lifetime) throw new Error('Expected the signed-in Home');
    const change = createVisitorChanges()[1]!;
    const draft = change.environments[0]!;
    const candidate = draft.choices.find((choice) => !choice.original)!;
    const link = DeploymentVersionDraftDesignLinkV1Schema.parse({
        versionId: candidate.id, ref: { serverId: harness.serverId, artifactId: 'design-offer' },
        revision: { headerVersion: 2, bodyVersion: 3 }, frameId: 'judged-frame', buildNumber: 8,
    });
    const version = { ...draft, links: { designs: [link] } };
    const openSurface = vi.fn<PluginSurfaceDestinationNavigationBinding['openSurface']>().mockResolvedValue({ ok: true });
    const binding: PluginSurfaceDestinationNavigationBinding = { targetKind: 'app', openSurface, registerOwner: () => () => {} };
    const nothing = () => {};
    const screen = await renderScreen(<PluginSurfaceDestinationNavigationBindingProvider binding={binding}>
        <DeploymentTestPage lifetime={lifetime} projectSourceId="site-project" demand={{ mounted: true, visible: true, focused: true }}
            change={change} version={version} actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW}
            onBack={nothing} onStart={nothing} onTurnOnInsights={nothing} onOpenApproval={nothing} />
    </PluginSurfaceDestinationNavigationBindingProvider>);
    await screen.pressByTestIdAsync(`visitor-links.design.${candidate.id}`);
    expect(openSurface).toHaveBeenCalledWith(expect.objectContaining({
        subPath: 'work/design-offer', input: { built: { number: 8, frameId: 'judged-frame' } },
    }), lifetime.scope, null, undefined);
});

it('copies a link that opens this very round in its Environment, and says when that failed', async () => {
    const signedIn = await resolveServerCredentialAccountScope(harness.serverId);
    if (signedIn.kind !== 'bound') throw new Error('Expected the signed-in Home');
    const lifetime = captureServerCredentialAccountScopeLifetime(signedIn);
    if (!lifetime) throw new Error('Expected the signed-in Home');
    const change = createVisitorChanges()[1]!, version = change.environments[0]!;
    const nothing = () => {};
    const page = (round?: number) => <DeploymentTestPage lifetime={lifetime} projectSourceId="site-project" demand={{ mounted: true, visible: true, focused: true }} round={round}
        change={change} version={version} actions={createVisitorVersionActions()} counted readOnly={round !== undefined} nowMs={VISITOR_VERSIONS_NOW}
        onBack={nothing} onStart={nothing} onTurnOnInsights={nothing} onOpenApproval={nothing} />;
    const screen = await renderScreen(page());
    const settled = (check: () => void) => vi.waitFor(async () => { await act(async () => {}); check(); });
    const press = async (times: number) => {
        await screen.pressByTestIdAsync('visitor-test.menu.trigger');
        await settled(() => expect(screen.findByTestId('visitor-test.share')).not.toBeNull());
        await screen.pressByTestIdAsync('visitor-test.share');
        await settled(() => expect(write).toHaveBeenCalledTimes(times));
        await settled(() => expect(readPresentationNotice()).not.toBeNull());
        return readDeploymentInsightsPath(new URL(write.mock.lastCall![0]).searchParams.get('deploymentInsights')!);
    };
    const here = { kind: 'environment', projectSourceId: 'site-project', environmentId: version.environmentId, lens: 'tests', key: change.key };
    expect(await press(1)).toEqual(here);
    expect(readPresentationNotice()?.message).toBe(t('shareSheet.linkCopied'));
    await screen.update(page(2));
    write.mockResolvedValueOnce(false);
    retirePresentationNotice();
    expect(await press(2)).toEqual({ ...here, round: 2 });
    expect(readPresentationNotice()?.message).toBe(t('shareSheet.copyLinkFailed'));
});

it.each([
    ['the live page', 'pageEditor.notOpened', 'pageEditor.notOpenedBody'],
    ['its design', 'visitorVersions.designNotOpened', null],
] as const)('says why another round could not open %s, and lets it be tried again', async (from, title, body) => {
    const signedIn = await resolveServerCredentialAccountScope(harness.serverId);
    if (signedIn.kind !== 'bound') throw new Error('Expected the signed-in Home');
    const lifetime = captureServerCredentialAccountScopeLifetime(signedIn);
    if (!lifetime) throw new Error('Expected the signed-in Home');
    const change = createVisitorChanges()[1]!, four = change.environments[0]!;
    const version = { ...four, mayChange: true, test: { ...four.test!, ...createVisitorTestDates(true), state: 'decide' as const },
        ...(from === 'its design' ? { links: { session: { id: 's1' }, designs: [{ versionId: 'b', ref: { serverId: harness.serverId, artifactId: 'design-offer' }, revision: { headerVersion: 2, bodyVersion: 3 }, frameId: 'b' }] } }
            : { links: undefined, pageAddress: 'https://kiln.example/', choices: four.choices.map((choice) => choice.original ? choice : { ...choice, value: { kind: 'page' as const, address: `/v1/page-files/${choice.id}` } }) }) };
    const alert = vi.spyOn(Modal, 'alert').mockImplementation(() => {});
    const nothing = () => {};
    // Only the opener is asked of the binding here; the design's read is refused before it is reached.
    const binding = { openSurface: async () => ({ ok: true }) } as unknown as React.ComponentProps<typeof PluginSurfaceDestinationNavigationBindingProvider>['binding'];
    const screen = await renderScreen(<PluginSurfaceDestinationNavigationBindingProvider binding={binding}>
        <DeploymentTestPage lifetime={lifetime} projectSourceId="site-project" demand={{ mounted: true, visible: true, focused: true }}
            change={change} version={version} reading={createVisitorReading('one-winner')} actions={createVisitorVersionActions()} counted nowMs={VISITOR_VERSIONS_NOW}
            onBack={nothing} onStart={nothing} onTurnOnInsights={nothing} onOpenApproval={nothing} />
    </PluginSurfaceDestinationNavigationBindingProvider>);
    for (const times of [1, 2]) {
        await screen.pressByTestIdAsync('visitor-test.round');
        await vi.waitFor(async () => { await act(async () => {}); expect(alert).toHaveBeenCalledTimes(times); });
    }
    expect(alert.mock.lastCall![0]).toBe(t(title));
    if (body) expect(alert.mock.lastCall![1]).toBe(t(body));
    // The Home's own cause, not a general "try later".
    else expect(alert.mock.lastCall![1]).not.toBe(t('visitorVersions.tryLater'));
    alert.mockRestore();
});
