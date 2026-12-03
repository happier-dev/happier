import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { storage } from '@/sync/domains/state/storageStore';
import { SessionRowLayoutBody } from '@/components/sessions/shell/row/SessionRowLayoutBody';
import type { SessionRowCustomLayout } from '@happier-dev/protocol/account/settings/accountSettings';
import { useSessionRowDisplay } from './useCollectionDisplayOptions';
import { installSessionShellCommonModuleMocks } from '@/components/sessions/shell/sessionShellTestHelpers';

installSessionShellCommonModuleMocks();

const initial = storage.getState();
afterEach(() => {
    standardCleanup();
    vi.restoreAllMocks();
    storage.setState(initial, true);
});

it.each([1, 25])('shares one Session layout subscription across View Options and %i mounted rows', async (count) => {
    const { SessionListViewOptionsButton } = await import('@/components/sessions/shell/sessionListChrome');
    const rowLayout = { preset: 'compact' as const };
    const subscribe = vi.spyOn(storage, 'subscribe');
    let renders = 0;
    let mounts = 0;
    const Row = React.memo(function Row({ layout }: { layout: SessionRowCustomLayout }) {
        renders++;
        React.useEffect(() => { mounts++; }, []);
        return <SessionRowLayoutBody layout={layout} sidebar density="compact" title={null} />;
    });
    function Sessions() {
        const { lanes, rowLayout } = useSessionRowDisplay();
        return <>
            <SessionListViewOptionsButton rowLayout={rowLayout} />
            {Array.from({ length: count }, (_, id) => <Row key={id} layout={lanes} />)}
        </>;
    }
    const screen = await renderScreen(<Sessions />);
    const selectedPreset = () => screen.root.findAll(node => Array.isArray(node.props.items))
        .flatMap(node => node.props.items).find(item => item.id === 'menu:lines')?.segments.selectedId;
    const initialRenders = renders;
    const layoutSubscriptions = () => subscribe.mock.calls.filter(([, options]) =>
        typeof options === 'object' && Array.isArray(options.settings) && options.settings.includes('collectionDisplayPreferencesV1'));
    expect(layoutSubscriptions()).toHaveLength(1);
    expect(selectedPreset()).toBe('preset:calm');
    await act(async () => storage.setState(state => ({
        settings: { ...state.settings, collectionDisplayPreferencesV1: { artifact: { presentation: 'grid' } } },
    })));
    expect(renders).toBe(initialRenders);
    await act(async () => storage.setState(state => ({
        settings: { ...state.settings, collectionDisplayPreferencesV1: { artifact: { presentation: 'grid' }, sessionWork: { rowLayout } } },
    })));
    expect(renders - initialRenders).toBe(count);
    expect(mounts).toBe(count);
    expect(selectedPreset()).toBe('preset:compact');
    expect(layoutSubscriptions()).toHaveLength(1);
});

it('drops a detail line whose only placed part is a spacer', async () => {
    const { resolveSessionRowLayout } = await import('./collectionDisplaySettings');
    const { CollectionRowContent } = await import('./CollectionRowContent');
    const layout = resolveSessionRowLayout({ preset: 'detailed' });
    const lines = (screen: Awaited<ReturnType<typeof renderScreen>>) =>
        screen.root.findByType(CollectionRowContent).props.lines?.map((line: { key: string }) => line.key);
    const empty = await renderScreen(<SessionRowLayoutBody layout={layout} density="compact" title={null} />);
    expect(lines(empty)).toBeUndefined();
    const withBranch = await renderScreen(<SessionRowLayoutBody layout={layout} density="compact" title={null}
        parts={{ branch: 'main' }} />);
    expect(lines(withBranch)).toEqual(['bottom']);
});
