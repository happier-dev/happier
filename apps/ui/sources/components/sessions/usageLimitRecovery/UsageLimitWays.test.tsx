import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';

import { UsageLimitWays } from './UsageLimitWays';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

it('offers no account that has nothing left, and goes on with the one that has', async () => {
    const used: (string | null)[] = [];
    const screen = await renderScreen(<UsageLimitWays projection={stayInChargeWorkSources({ limited: true }).projection} leadAgentId="claude"
        nowMs={0} resetAtMs={null} onUseAccount={key => { used.push(key); }}
        accounts={[{ key: 'empty', label: 'empty@example.com', leftRatio: 0 }, { key: 'free', label: 'free@example.com', leftRatio: 0.4 }]} />);
    expect(screen.getTextContent()).not.toContain('empty@example.com');
    expect(screen.getTextContent()).toContain(t('stayInCharge.useAccount', { account: 'free@example.com' }));
    await screen.pressByTestIdAsync('session-usageLimit-ways:account:choose');
    expect(used).toEqual(['free']);
});
