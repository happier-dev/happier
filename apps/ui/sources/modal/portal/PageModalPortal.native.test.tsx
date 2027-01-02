import * as React from 'react';
import { Text, View } from 'react-native';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CommentWalk, usePluginTranslation } from '@happier-dev/plugin-ui';
import { PluginUiProvider } from '@happier-dev/plugin-ui/advanced';
import { FlowSheet } from '@happier-dev/plugin-ui/components';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { CorePluginUiPresentationScope } from '@/components/plugins/surfaces/CorePluginUiPresentationScope';
import { PluginModalCardFooterSlotContext } from '@/components/plugins/surfaces/pluginModalCardFooterSlot';
import { PluginSurfaceFocusEligibilityProvider } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { ModalProvider } from '@/modal';
import { createHostApiStub, createSurfaceContext } from '../../../../../packages/plugin-ui/src/surfaceFixture.testSupport';
import '@/components/reviews/comments/CommentWalk';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' });
});
vi.mock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock().module;
});

afterEach(standardCleanup);

/** A plugin's page whose box is only as tall as its own short content; the App's host and modal stay real. */
function Page(props: React.PropsWithChildren<{ shown?: boolean }>) {
    const [context] = React.useState(createSurfaceContext);
    const [hostApi] = React.useState(() => createHostApiStub(context));
    return <InjectedAuthProvider credentials={null}><ModalProvider>
        <PluginSurfaceFocusEligibilityProvider active={props.shown !== false}>
            <View testID="short-page">
                <PluginUiProvider hostApi={hostApi} context={context}>
                    <CorePluginUiPresentationScope>{props.children}</CorePluginUiPresentationScope>
                </PluginUiProvider>
            </View>
        </PluginSurfaceFocusEligibilityProvider>
    </ModalProvider></InjectedAuthProvider>;
}

type Screen = Awaited<ReturnType<typeof renderScreen>>;
function around(screen: Screen, testID: string) {
    const found = [];
    for (let node = screen.findByTestId(testID)?.parent ?? null; node; node = node.parent) found.push(node);
    return found;
}
const inPage = (screen: Screen, testID: string) => around(screen, testID).some(node => node.props.testID === 'short-page');

/** A form in the sheet that reads its plugin's words and has its action pinned by the sheet. */
function Form() {
    const offer = React.useContext(PluginModalCardFooterSlotContext);
    const translate = usePluginTranslation();
    React.useLayoutEffect(() => { offer?.(<Text testID="save">Save</Text>); return () => offer?.(null); }, [offer]);
    return <Text testID="words">{translate('plugins.example.missing', 'Host name')}</Text>;
}

describe('a modal drawn by a native page', () => {
    it('stands a plugin sheet on the screen, not in the short page that opened it', async () => {
        const onOpenChange = vi.fn();
        function Sheet() {
            const [open, setOpen] = React.useState(true);
            return <FlowSheet open={open} title="Connect a database" testID="sheet"
                onOpenChange={next => { onOpenChange(next); setOpen(next); }}><Form /></FlowSheet>;
        }
        const screen = await renderScreen(<Page><Sheet /></Page>);
        await vi.waitFor(() => expect(screen.findByTestId('words')).not.toBeNull());
        expect(screen.getTextContent()).toContain('Host name');
        expect(screen.findByTestId('save')).not.toBeNull();
        expect({ body: inPage(screen, 'words'), footer: inPage(screen, 'save') }).toEqual({ body: false, footer: false });
    });

    it('hides the sheet with its page and shows it again', async () => {
        const page = (shown: boolean) => <Page shown={shown}><FlowSheet open title="Connect a database" onOpenChange={() => undefined}><Form /></FlowSheet></Page>;
        const screen = await renderScreen(page(true));
        await vi.waitFor(() => expect(screen.findByTestId('words')).not.toBeNull());
        const hidden = () => around(screen, 'words').some(node => node.props.accessibilityElementsHidden === true);
        expect(hidden()).toBe(false);
        await screen.update(page(false));
        expect(hidden()).toBe(true);
        await screen.update(page(true));
        expect(hidden()).toBe(false);
    });

    it('stands the walk through comments on the screen too', async () => {
        const screen = await renderScreen(<Page><CommentWalk sourceName="GitHub" subject="#48"
            comments={[{ id: 'one', author: 'sam', body: 'Is a lost zero wanted here?', path: 'src/label.js', line: 32 }]}
            onReply={async () => ({ status: 'done' })} /></Page>);
        await vi.waitFor(() => expect(screen.findByTestId('comment-walk:open')).not.toBeNull());
        await screen.pressByTestIdAsync('comment-walk:open');
        expect(screen.findByTestId('review-one:card:one')).not.toBeNull();
        expect(inPage(screen, 'review-one:card:one')).toBe(false);
    });
});
