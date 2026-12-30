import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { InjectedAuthProvider } from '@/auth/context/AuthContext';
import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

import { UsageLimitHelpersNote } from './UsageLimitHelpersNote';
import { isUsageLimitedWorkItem } from './usageLimitHelpers';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

it('names the helpers a limit holds up at a lead that goes on, and opens the one that needs somebody', async () => {
    const held = stayInChargeWorkSources({ limited: true }).projection.sessions.filter(isUsageLimitedWorkItem);
    const [waiting, stuck] = [{ ...held[0]!, title: 'Page', usageLimit: { ...held[0]!.usageLimit!, state: 'waiting' as const } },
        { ...held[0]!, key: 'stuck', title: 'Checkout', status: { ...held[0]!.status, word: 'At its limit' } }];
    const screen = await renderScreen(<UsageLimitHelpersNote helpers={[waiting, stuck]} serverId="home" />, {
        wrapper: ({ children }) => <InjectedAuthProvider credentials={null}>{children}</InjectedAuthProvider>,
    });
    expect(screen.getTextContent()).toContain('At its limit');
    expect(screen.getTextContent()).toContain(t('stayInCharge.standsStill', { names: 'Page and Checkout', count: 2 }));
    expect(screen.getTextContent()).toContain(t('stayInCharge.openHelper', { name: 'Checkout' }));
    expect(screen.getTextContent()).not.toContain(t('stayInCharge.openHelper', { name: 'Page' }));
});
