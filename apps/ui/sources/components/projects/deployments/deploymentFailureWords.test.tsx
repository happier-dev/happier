import * as React from 'react';
import { createDeploymentReceiptHeaderV1 } from '@happier-dev/protocol/testing/deploymentHeaderFixturesV1';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
const { DeploymentServingReceipt } = await import('./DeploymentServingReceipt');
const { DeploymentActivityTimeline } = await import('./DeploymentActivityTimeline');
const { deploymentCardRunWords } = await import('./deploymentPresentation');

afterEach(standardCleanup);

type Screen = Awaited<ReturnType<typeof renderScreen>>;
/** The tightest line limit around these words; 0 when nothing cuts them. */
function lineLimitOf(screen: Screen, words: string): number {
    const holding = screen.findAll(node => node.children.includes(words));
    expect(holding.length, `"${words}" is shown`).toBeGreaterThan(0);
    const limits: number[] = [];
    for (let node: Screen['root'] | null = holding[0] ?? null; node; node = node.parent) if (node.props.numberOfLines) limits.push(node.props.numberOfLines);
    return limits.length === 0 ? 0 : Math.min(...limits);
}

const failure = { code: 'resource_forbidden', phase: 'admission' as const };
const refused = { ...createDeploymentReceiptHeaderV1({ id: 'receipt-refused', state: 'failed', settledAtMs: Date.now() }), title: 'fix: menu', failure };
const words = deploymentCardRunWords(refused, 'failed', failure);

const card = (kind: 'running' | 'failed', title: string, lead: string, phone: boolean) => renderScreen(<DeploymentServingReceipt receipt={null}
    still={false} address={null} byYou phone={phone} onOpenReceipt={() => {}} serverId="home"
    run={{ kind, title, lead, startedAtMs: null, steps: [], band: () => null, action: null }} />);

it.each([['desktop', false], ['phone', true]] as const)('the app’s card says why a deploy failed and what to do about it in full (%s)', async (_width, phone) => {
    const screen = await card('failed', words.title, words.lead!, phone);
    expect(lineLimitOf(screen, words.title)).toBe(0);
    expect(lineLimitOf(screen, words.lead!)).toBe(0);
});

it('keeps the commit a running deploy builds short', async () => {
    const screen = await card('running', 'Deploying 7f3e2b1', 'fix: menu', false);
    expect(lineLimitOf(screen, 'fix: menu')).toBe(2);
});

it('recent activity says why a deploy failed and what to do about it in full', async () => {
    const screen = await renderScreen(<DeploymentActivityTimeline receipts={[refused]} accountId="viewer" lifetime={null} onOpen={() => {}} />);
    expect(lineLimitOf(screen, words.lead!)).toBe(0);
});
