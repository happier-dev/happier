/// <reference types="vite/client" />
import * as React from 'react';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { mergeChromeConfig } from '@/modal/components/customModalChrome';
import type { CustomModalChromeConfig } from '@/modal/types';
import { useConnectSheetHeading } from './useConnectSheetHeading';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

function StepHeading(props: Readonly<{ leadingKey: string; title: string; onChrome: (chrome: CustomModalChromeConfig | null) => void }>) {
    const [chrome, setChromeState] = React.useState<CustomModalChromeConfig | null>(null);
    const setChrome = React.useCallback((next: CustomModalChromeConfig | null) =>
        setChromeState(current => mergeChromeConfig(current, next)), []);
    useConnectSheetHeading({ request: { intent: 'add' }, onClose: () => {}, onResult: () => {}, setChrome }, {
        title: props.title, subtitle: '', leading: null, leadingKey: props.leadingKey,
    });
    props.onChrome(chrome);
    return <View />;
}

it('names each step as its own screen, so a chosen service fits its form while a method switch keeps the height', async () => {
    let chrome: CustomModalChromeConfig | null = null;
    const onChrome = (next: CustomModalChromeConfig | null) => { chrome = next; };
    const screenKey = () => (chrome as CustomModalChromeConfig | null)?.kind === 'card'
        ? (chrome as Extract<CustomModalChromeConfig, { kind: 'card' }>).screenKey : undefined;
    const screen = await renderScreen(<StepHeading leadingKey="catalog" title="Connect a service" onChrome={onChrome} />);
    try {
        const catalog = screenKey();
        expect(catalog).toBeDefined();
        await screen.update(<StepHeading leadingKey="vercel/account" title="Connect Vercel" onChrome={onChrome} />);
        const service = screenKey();
        expect(service).not.toBe(catalog);
        await screen.update(<StepHeading leadingKey="vercel/account" title="Paste a Vercel token" onChrome={onChrome} />);
        expect(screenKey()).toBe(service);
    } finally { await screen.unmount(); }
});
