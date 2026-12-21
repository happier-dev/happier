import * as React from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';
import { WidgetFrame } from '@/components/widgets/frame/WidgetFrame';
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
