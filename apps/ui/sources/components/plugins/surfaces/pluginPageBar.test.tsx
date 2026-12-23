import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createExpoRouterMock } from '@/dev/testkit/mocks/router';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const router = createExpoRouterMock();
installSettingsViewCommonModuleMocks({ router: () => router.module });

const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { Stack } = await import('@/components/appShell/workspace/destinationRoute');
const { DefaultBackButton } = await import('@/components/navigation/Header');
const { usePluginPageBar } = await import('./pluginPageBar');

/** The page's own header: it names the bar while it is mounted. */
function PageName(props: Readonly<{ bar: ReturnType<typeof usePluginPageBar>; title: string }>) {
    const { publishTitle } = props.bar;
    React.useEffect(() => {
        publishTitle?.(props.title);
        return () => publishTitle?.(undefined);
    }, [publishTitle, props.title]);
    return null;
}

function PushedDetail(props: Readonly<{ bar: ReturnType<typeof usePluginPageBar>; from: string }>) {
    const { publishBack } = props.bar;
    React.useEffect(() => {
        publishBack?.(() => {}, props.from);
        return () => publishBack?.(null);
    }, [publishBack, props.from]);
    return null;
}

function Page(props: Readonly<{ detail: boolean; keepsHeader: boolean }>) {
    const bar = usePluginPageBar();
    return <>
        {props.detail && !props.keepsHeader ? null : <PageName bar={bar} title="Insights" />}
        {props.detail ? <PushedDetail bar={bar} from="Statements" /> : null}
    </>;
}

function page(detail: boolean, keepsHeader: boolean) {
    return <DestinationInstanceHost tabId="database" ref={{ kind: 'settings', params: {} }} pathname="/plugins/acme/page"
        focused visible phone navigation={{ push() {}, replace() {}, back() {} }}>
        <Stack.Screen options={{ headerTitle: 'Database' }} />
        <Page detail={detail} keepsHeader={keepsHeader} />
    </DestinationInstanceHost>;
}

describe('the phone bar of a plugin page', () => {
    // A page whose header steps aside for the detail, and one whose header stays mounted behind it.
    it.each([false, true])('says only where Back goes while a detail is pushed, then names the page again (header stays: %s)', async (keepsHeader) => {
        const screen = await renderScreen(page(false, keepsHeader));
        const text = () => {
            const header = screen.findByTestId('workspace-destination-header')!;
            return ['Insights', 'Database', 'Statements'].filter(word => header.findAll(node => node.props.children === word).length > 0);
        };
        expect(text()).toEqual(['Insights']);

        await screen.update(page(true, keepsHeader));
        expect(text()).toEqual(['Statements']);
        expect(screen.findByTestId('workspace-destination-header')!.findByType(DefaultBackButton).props.label).toBe('Statements');

        await screen.update(page(false, keepsHeader));
        expect(text()).toEqual(['Insights']);
    });
});
