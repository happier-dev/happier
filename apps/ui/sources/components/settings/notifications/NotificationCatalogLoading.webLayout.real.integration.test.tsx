// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { View } from 'react-native';
import { expect, it, vi } from 'vitest';
import { DEFAULT_ATTENTION_DELIVERY_POLICY_V1 } from '@happier-dev/protocol/account/settings/attentionDeliveryPolicy';
import { ExpoPushNotificationChannelRecordV1Schema } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
vi.mock('@/components/ui/forms/Switch', async () => vi.importActual('@/components/ui/forms/Switch.web'));
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('@hugeicons/react-native', () => ({ HugeiconsIcon: () => null }));
vi.mock('react-native-reanimated', async () => {
    const mock = (await import('@/dev/testkit/mocks/reanimated')).createReanimatedModuleMock();
    const native = await import('react-native');
    const Animated = { ...mock.default, View: native.View, ScrollView: native.ScrollView, Text: native.Text };
    return { ...mock, ...Animated, default: Animated };
});
installWebLayoutBridge();
const { NotificationPushSection } = await import('./NotificationPushSection');
const { NotificationTypesSection } = await import('./NotificationTypesSection');
const { ListPresentationProvider } = await import('@/components/ui/lists/listPresentation');

it('settles unknown catalog switches without replacing row hosts or moving rows', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const builtin = ExpoPushNotificationChannelRecordV1Schema.parse({ v: 1, id: 'builtin', kind: 'expo_push', enabled: true,
        topics: { machines: true }, readyIncludeMessageText: false, requestIncludeMessageText: false });
    const noop = () => {};
    const render = (pending: boolean) => <View style={{ width: 640 }}><ListPresentationProvider value="page">
        <NotificationPushSection homeName="Home" pushEnabled={!pending} pending={pending} setPushEnabled={noop}
            mutePhoneWhenComputerFocused={false} setMutePhoneWhenComputerFocused={noop} openPushTroubleshooting={noop} />
        <NotificationTypesSection policy={DEFAULT_ATTENTION_DELIVERY_POLICY_V1} builtin={pending ? undefined : builtin}
            pushEnabled={!pending} pending={pending} setEventEnabled={noop} setReadyPreviewEnabled={noop}
            setRequestPreviewEnabled={noop} setMachinesEnabled={noop} setMessageContentEnabled={noop} />
    </ListPresentationProvider></View>;
    const ids = ['settings-notifications-push-enabled', 'settings-notifications-type-machines'];
    const row = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)!;
    try {
        await act(async () => root.render(render(true)));
        const beforeNodes = ids.map(row);
        const before = await measureWebLayout(host, { viewport: { width: 800, height: 1600 }, settle: replay => act(replay) });
        await act(async () => root.render(render(false)));
        const after = await measureWebLayout(host, { viewport: { width: 800, height: 1600 }, settle: replay => act(replay) });
        for (const id of ids) {
            expect(before.rect(id).height).toBeGreaterThan(0);
            expect(after.rect(id).top, `${id} moved when the catalog settled`).toBe(before.rect(id).top);
            expect(after.rect(id).height, `${id} changed height when the catalog settled`).toBe(before.rect(id).height);
            expect(row(id).getAttribute('role')).toBe('switch');
            expect(row(id).getAttribute('aria-checked')).toBe('true');
        }
        ids.forEach((id, index) => expect(row(id)).toBe(beforeNodes[index]));
        await act(async () => root.render(render(true)));
        ids.forEach((id, index) => expect(row(id)).toBe(beforeNodes[index]));
        for (const node of beforeNodes) {
            expect(node).toBeTruthy();
            expect(node.getAttribute('role')).not.toBe('switch');
            expect(node.getAttribute('aria-checked')).toBeNull();
            expect(node.querySelector('[role="switch"]')).toBeNull();
            const drawing = node.querySelector<HTMLElement>('[aria-hidden="true"]');
            expect(drawing).toBeTruthy();
            expect(getComputedStyle(drawing!).visibility).toBe('hidden');
        }
    } finally {
        await act(async () => root.unmount());
        host.remove();
    }
});
