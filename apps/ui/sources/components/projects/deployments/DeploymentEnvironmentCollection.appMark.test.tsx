// @vitest-environment jsdom
import * as React from 'react';
import { expect, it, vi } from 'vitest';
import { createDeploymentEnvironmentHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import type { DeploymentTemplateRefV1 } from '@happier-dev/protocol/deployments/storedAppInputV1';
import { deriveMarketplaceSourceId } from '@happier-dev/protocol/marketplace';
import { installWebLockManagerMock } from '@/auth/storage/tokenStorage.web.testHelpers';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createPromptLibraryCatalogBoundary } from '@/dev/testkit/harness/promptLibraryCatalogBoundary';
import { installRealActionExecutorModuleLoader, serveActionHomes } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';

installPromptRegistriesCommonModuleMocks({ storage: original => original() });
installDisconnectedServerSocketBoundary();
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());

const { captureLazyActionAccountContext } = await import('@/sync/ops/actions/actionAccountContext');
const { storage } = await import('@/sync/domains/state/storageStore');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { getActiveServerSnapshot, setActiveServer } = await import('@/sync/domains/server/serverRuntime');
const { SafeExpoImage } = await import('@/components/ui/media/SafeExpoImage');
const { Icon } = await import('@/components/ui/icons/Icon');
const { DeploymentEnvironmentCollection } = await import('./DeploymentEnvironmentCollection');

it('uses one listing per addressed source for older App versions and reuses the listing after reopening', async () => {
    const targetUrl = 'https://deployment-catalog-addressed.test';
    const activeUrl = 'https://deployment-catalog-active.test';
    const catalogUrl = (home: string, name: string) => `${home}/${name}.json`;
    function source(home: string, name: string) {
        const url = catalogUrl(home, name);
        return { id: deriveMarketplaceSourceId(url), title: name, format: 'happier-catalog' as const,
            kinds: ['app' as const], url, enabled: true, addedAt: 1 };
    }
    const first = source(targetUrl, 'first');
    const second = source(targetUrl, 'second');
    const unlinkedSource = source(targetUrl, 'unlinked');
    const activeSource = source(activeUrl, 'active');
    const targetCatalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources: [first, second, unlinkedSource] } }] });
    const activeCatalog = createPromptLibraryCatalogBoundary({ records: [{ key: 'registry-sources',
        value: { v: 2, disabledSourceIds: [], sources: [activeSource] } }] });
    const artwork = (name: string) => `${targetUrl}/${name}.png`;
    const pin = (sourceId: string, itemId: string, version: string): DeploymentTemplateRefV1 => ({
        sourceId, itemId, version, ref: { kind: 'version', version },
    });
    const reads: string[] = [];
    const previous = getActiveServerSnapshot();
    const webLocks = installWebLockManagerMock();
    try {
        const homes = await serveActionHomes({ homes: [
            { key: 'target', serverUrl: targetUrl, serverIdentityId: 'srv_' + 'c'.repeat(32), accountId: 'target', currentAccount: true },
            { key: 'active', serverUrl: activeUrl, serverIdentityId: 'srv_' + 'd'.repeat(32), accountId: 'active', currentAccount: true },
        ], route: async request => {
            const name = request.path.slice(1, -5);
            const publisher = { first, second, unlinked: unlinkedSource, active: activeSource }[name as 'first' | 'second' | 'unlinked' | 'active'];
            if (publisher && request.url.href === publisher.url) {
                reads.push(request.url.href);
                return Response.json({ v: 1, kind: 'happier-catalog', items: [{ summary: {
                    sourceId: publisher.id, kind: 'app', itemId: 'status', version: '4', title: 'Status',
                    iconUrl: request.home === 'target' ? artwork(name) : `${activeUrl}/foreign.png`,
                } }] });
            }
            if (request.path === '/v1/features' || request.path === '/v1/features/authenticated') return Response.json({});
            if (request.accountId !== request.home) return undefined;
            const catalog = request.home === 'target' ? targetCatalog : activeCatalog;
            return (await catalog.handle(request.path, { method: request.method })) ?? undefined;
        } });
        const activeScope = { serverId: homes.homes.active.id, accountId: 'active' };
        const restoreExecutor = await installRealActionExecutorModuleLoader();
        try {
            await storage.getState().activateSettingsScope(activeScope);
            storage.getState().applySettingsForScope(activeScope, storage.getState().settings, 1);
            storage.getState().activateProfileScope(activeScope);
            publishAppliedActiveServerSnapshot(getActiveServerSnapshot());
            const account = await captureLazyActionAccountContext(homes.homes.target.id);
            try {
                expect(getActiveServerSnapshot().serverId).toBe(homes.homes.active.id);
                const items = [
                    { id: 'public', template: pin(first.id, 'status', '1') },
                    { id: 'regional', template: pin(first.id, 'status', '2') },
                    { id: 'another-publisher', template: pin(second.id, 'status', '3') },
                    { id: 'other-app', template: pin(second.id, 'different', '3') },
                    { id: 'unlinked', template: pin(unlinkedSource.id, 'status', '1') },
                ].map(({ id, template }) => ({ environment: createDeploymentEnvironmentHeaderV1({ id,
                    runtimeTargetLinkId: id === 'unlinked' ? undefined : 'linked-target' }), title: id, catalogTemplate: template }));
                const rail = () => <DeploymentEnvironmentCollection items={items} selectedId={null} stale={null}
                    onSelect={() => {}} drafting={false} onAdd={null} lifetime={account.accountLifetime} />;
                for (const _ of [1, 2]) {
                    const screen = await renderScreen(rail());
                    try {
                        await waitForHomeGovernance(() => {
                            const urls = screen.findAllByType(SafeExpoImage).flatMap(image =>
                                typeof image.props.source === 'object' && image.props.source !== null && 'uri' in image.props.source
                                    ? [image.props.source.uri] : []);
                            expect(urls.sort()).toEqual([artwork('first'), artwork('first'), artwork('second')]);
                        });
                        expect(screen.findAllByType(Icon).some(icon => icon.props.name === 'link-break')).toBe(true);
                        expect([...reads].sort()).toEqual([first.url, second.url].sort());
                    } finally { await screen.unmount(); }
                }
            } finally {
                account.dispose();
            }
        } finally {
            restoreExecutor();
            await homes.dispose();
            await setActiveServer({ serverId: previous.serverId, scope: 'device' });
            standardCleanup();
        }
    } finally {
        webLocks.restore();
    }
});
