import * as React from 'react';
import { expect, it, vi } from 'vitest';

import { stayInChargeWorkSources } from '@/components/dev/stayInCharge/stayInChargeFixture';
import { renderScreen } from '@/dev/testkit';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

import { UsageLimitWays } from './UsageLimitWays';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

it('offers no account that has nothing left, and goes on with the one that has', async () => {
    const used: (string | null)[] = [];
    const screen = await renderScreen(<UsageLimitWays projection={stayInChargeWorkSources({ limited: true }).projection} leadAgentId="claude"
        nowMs={0} resetAtMs={null} onUseAccount={key => { used.push(key); }}
        accounts={[
            { key: 'empty', label: 'empty@example.com', leftRatio: 0, staleSince: null },
            { key: 'free', label: 'free@example.com', leftRatio: 0.4, staleSince: null },
        ]} />);
    expect(screen.getTextContent()).not.toContain('empty@example.com');
    expect(screen.getTextContent()).toContain(t('stayInCharge.useAccount', { account: 'free@example.com' }));
    await screen.pressByTestIdAsync('session-usageLimit-ways:account:choose');
    expect(used).toEqual(['free']);
});

it('shows when the suggested headroom was read in the description and account tile', async () => {
    const now = Date.now();
    const oldAt = now - 600_000;
    const accounts = [
        { key: 'old', label: 'old@example.com', leftRatio: 0.32, staleSince: oldAt },
        { key: 'fresh', label: 'fresh@example.com', leftRatio: 0.32, staleSince: null },
    ];
    const percent = (0.32).toLocaleString(undefined, { style: 'percent', maximumFractionDigits: 0 });
    const oldAsOf = t('settingsOverview.asOf', { time: formatAsOfTime(oldAt) });
    const asOfLabel = t('settingsOverview.asOf', { time: '' }).trim();
    const screen = await renderScreen(<UsageLimitWays
        projection={stayInChargeWorkSources({ limited: true }).projection}
        leadAgentId="claude" nowMs={now} resetAtMs={null} onUseAccount={() => undefined} accounts={accounts}
    />);
    const description = (account: string) => t('stayInCharge.headroom', { account, percent });
    const oldTile = screen.findByTestId('session-usageLimit-account:old')!;
    const freshTile = screen.findByTestId('session-usageLimit-account:fresh')!;

    expect.soft(screen.getTextContent()).toContain(`${description('old@example.com')} ${oldAsOf}`);
    expect.soft(screen.getTextContent(oldTile).replaceAll('\u00a0', ' ')).toContain(`${percent} · ${oldAsOf}`);
    expect(screen.getTextContent(freshTile)).toContain(percent);
    expect(screen.getTextContent(freshTile)).not.toContain(asOfLabel);

    await screen.pressByTestIdAsync('session-usageLimit-account:fresh');
    const freshDescription = description('fresh@example.com');
    expect(screen.getTextContent()).toContain(freshDescription);
    expect(screen.getTextContent()).not.toContain(`${freshDescription} ${asOfLabel}`);
});
