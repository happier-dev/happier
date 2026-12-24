import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';
import { StyleSheet } from 'react-native';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
import { usageBodyOccurrence, useUsageBodyHeightMemory } from '@/components/settings/usage/widgets/usageBodyHeightMemory';
import { BuiltinWidgetBody } from './BuiltinWidgetBody';

const chunk = await vi.hoisted(async () => (await import('@/dev/testkit/hooks/createDeferred')).createDeferred<void>());
// Hold the module loader's handoff, then return the real Usage body.
vi.mock('@/components/settings/usage/widgets/UsageWidgetBodyHost', async importOriginal => {
    await chunk.promise;
    return importOriginal();
});
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeNativeMock({ platformOS: 'ios' }));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('socket.io-client', async importOriginal =>
    (await import('@/dev/testkit/harness/serverAccountConnectionHarness')).createSocketIoClientBoundary(importOriginal));

afterEach(standardCleanup);

const presentation = { size: 'medium' as const, footprint: getWidgetSizeFootprintV1('home', 'medium')! };

function DrawnBody() {
    const { onLayout } = useUsageBodyHeightMemory(usageBodyOccurrence('usage-reading', 'seen-usage.widget'), { facts: true, settled: true });
    React.useEffect(() => onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 66 } } } as Parameters<typeof onLayout>[0]), [onLayout]);
    return null;
}

it('holds the height a Usage body last drew while its code loads', async () => {
    const frame = (body: React.ReactElement) => <WidgetFrame testID="seen-usage" frameStyle="plain" placement="home" bodyHeight="content"
        title="Period summary" mark="squares-four" widgetPresentation={presentation} body={{ kind: 'content', children: body }} />;
    const drawn = await renderScreen(frame(<DrawnBody />));
    await drawn.unmount();
    const screen = await renderScreen(frame(<BuiltinWidgetBody id="usage_period_summary" target={{ kind: 'app' }}
        input={{}} serverId="usage-reading" testID="seen-usage.widget" />));
    expect(StyleSheet.flatten(screen.findHostByTestId('seen-usage.widget.room')?.props.style)).toMatchObject({ height: 66 });
    // Nor does the frame reserve its declared rows around the held height.
    expect(StyleSheet.flatten(screen.findHostByTestId('seen-usage.viewport')?.props.style).minHeight).toBeUndefined();
    await screen.unmount();
});

it('shows a loading body in a phone Home frame before the Usage chunk arrives', async () => {
    const screen = await renderScreen(<WidgetFrame testID="phone-usage" frameStyle="card" placement="home"
        title="Limits" mark="squares-four" widgetPresentation={{ size: 'medium', footprint: getWidgetSizeFootprintV1('home', 'medium')! }}
        body={{ kind: 'content', children: <BuiltinWidgetBody id="usage_capacity" target={{ kind: 'app' }}
            input={{}} serverId="usage-reading" testID="phone-usage.widget" /> }} />);
    try {
        expect(screen.findHostByTestId('phone-usage.widget.loading')).not.toBeNull();
    } finally {
        await screen.unmount();
        chunk.resolve();
        await act(async () => {});
    }
});
