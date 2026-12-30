import * as React from 'react';
import type { DestinationNavigation } from '@/components/appShell/workspace/destinationInstanceContext';
import { expect, it, onTestFinished, vi } from 'vitest';
import { act, renderScreen, standardCleanup } from '@/dev/testkit';
import { installPromptRegistriesCommonModuleMocks } from '@/components/settings/prompts/registries/promptRegistriesScreenTestHelpers';
import { createSeededSkillsHome } from '@/dev/testkit/harness/skillsSurfaceHarness';
import type { StoreDiscoverItem } from './storeDiscoverModel';

installPromptRegistriesCommonModuleMocks({ storage: original => original() });
vi.mock('expo-router/build/react-navigation/native/index', async () =>
    (await import('@/dev/testkit/mocks/reactNavigation')).createReactNavigationNativeMock());
const { StoreDirectory } = await import('./StoreDirectorySection');
const { useSkillAdded } = await import('../catalog/storeAdded');

it('marks the authored Software row while its Discover listing is open and clears it on close', async () => {
    const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
    const { usePluginsOpenItem } = await import('@/components/settings/plugins/model/usePluginsOpenItem');
    const { Collection } = await import('@happier-dev/plugin-ui');
    const reference = { type: 'software',
        value: { pluginId: 'happier.machine.recipes', recipeId: 'google-chrome', revision: '1' } } as const;
    const row: StoreDiscoverItem = { id: 'chrome', key: 'authored-chrome', sourceId: 'curated',
        reference, kind: 'software', title: 'Google Chrome', description: null };
    function Directory() {
        const { openStore, closeStore } = usePluginsOpenItem();
        return <><StoreDirectory testID="discover.software" accessibilityLabel="Discover"
            sections={[{ key: 'picks', title: 'Picks', items: [row] }]} showKind={false}
            onOpen={() => openStore({ ...reference, target: { scope: { serverId: 'home', accountId: 'owner' }, machine: { serverIdentityId: 'srv_home', machineId: 'work' } } })}
            onAdd={() => {}} />
            <CloseListing onClose={closeStore} /></>;
    }
    function CloseListing(_: { onClose(): void }) { return null; }
    function Host() {
        const [params, setParams] = React.useState<Record<string, string>>({});
        const navigation = React.useMemo<DestinationNavigation>(() => ({ push: () => {}, replace: () => {}, back: () => {},
            setParams: values => setParams(previous => {
                const next = { ...previous };
                for (const [key, value] of Object.entries(values)) {
                    if (value === undefined) delete next[key]; else next[key] = String(value);
                }
                return next;
            }) }), []);
        return <DestinationInstanceHost tabId="discover" ref={{ kind: 'plugins', params }}
            pathname="/plugins" focused visible navigation={navigation}><Directory /></DestinationInstanceHost>;
    }
    const screen = await renderScreen(<Host />);
    const collection = () => screen.root.findByType(Collection).props.model;
    await act(async () => collection().actions.open('picks|authored-chrome'));
    expect(collection().openKey).toBe('picks|authored-chrome');
    await act(async () => screen.root.findByType(CloseListing).props.onClose());
    expect(collection().openKey).toBeNull();
    await screen.unmount();
});

it('uses native membership for Discover Added controls and labels Design System results as individual items', async () => {
    const reference = { type: 'registryItem', kind: 'skill', sourceId: 'test:skills', itemId: 'review', version: '1' } as const;
    const home = await createSeededSkillsHome('https://store-discover-membership.test', { skills: [{ id: 'held-review', header: {
        skillLock: { provenance: { kind: 'registry', registry: { sourceId: reference.sourceId, itemId: reference.itemId,
            format: 'skills-sh', sourceUrl: 'https://skills.sh', importedAt: 1,
            ref: { kind: 'gitTree', repo: 'https://example.com/skills.git', commit: 'pinned', treeSha: 'tree', path: 'review' } } }, updatePolicy: 'manual' },
    } }] });
    onTestFinished(async () => { await standardCleanup(); await home.dispose(); });
    const skill: StoreDiscoverItem = { id: 'review', key: JSON.stringify(reference), sourceId: 'curated', reference,
        kind: 'skill', title: 'Review', description: 'Review changes' };
    const agent: StoreDiscoverItem = { id: 'agent', key: 'agent', sourceId: 'curated',
        reference: { type: 'agentContribution', targetKey: 'codex' }, kind: 'agent', title: 'Agent', description: 'Built in' };
    const designSystem: StoreDiscoverItem = { id: 'studio-tokens', key: 'studio-tokens', sourceId: 'curated', kind: 'designSystem',
        reference: { type: 'registryItem', kind: 'designSystem', sourceId: 'curated', itemId: 'studio-tokens', version: '1' },
        title: 'Studio tokens', description: 'Shared design tokens' };
    let nativeAdded = false;
    function NativeMembership() {
        const added = useSkillAdded(true, [reference]);
        nativeAdded = added({ ...reference, title: 'Review' });
        return null;
    }
    const screen = await renderScreen(<><NativeMembership /><StoreDirectory testID="discover.membership" accessibilityLabel="Discover"
        sections={[{ key: 'picks', title: 'Picks', items: [skill, agent, designSystem] }]} showKind onOpen={() => {}} onAdd={() => {}} /></>);
    await vi.waitFor(() => expect(nativeAdded).toBe(true));
    await vi.waitFor(() => expect(screen.findAllByTestId('discover.membership.review.add.added').length).toBeGreaterThan(0));
    expect(screen.findAllByTestId('discover.membership.review.add.add')).toHaveLength(0);
    expect(screen.findAllByTestId('discover.membership.agent.add.add')).toHaveLength(0);
    expect(screen.getTextContent()).toContain('capabilities.store.kindWord.designSystem');
});
