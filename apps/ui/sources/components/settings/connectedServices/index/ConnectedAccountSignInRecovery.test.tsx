import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { measureMountedCollections, pressTestInstanceAsync, renderScreen } from '@/dev/testkit';
import { installConnectedServicesCommonModuleMocks } from '../connectedServicesTestHelpers';
import { ConnectedAccountIndexRowView, type ConnectedAccountIndexFacts, type ConnectedAccountIndexEntry } from './ConnectedAccountIndexRow';
import { ConnectedAccountCards } from './ConnectedAccountCard';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { t } from '@/text';

installConnectedServicesCommonModuleMocks();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

const facts: ConnectedAccountIndexFacts = {
    usage: { kind: 'none' }, planLabel: null, subscription: null, recoveryCredits: null,
    fetchedAt: null, staleSince: null, refreshing: false, refresh: null,
};

/** One account on the shared Collection card, its live facts mounted around it as the index mounts them. */
function Card(props: ConnectedAccountIndexEntry & Readonly<{ facts: ConnectedAccountIndexFacts; compact?: boolean }>) {
    const { facts: cardFacts, compact = false, ...entry } = props;
    return <ConnectedAccountCards testID="cards" accessibilityLabel="Accounts" compact={compact} band={!compact} now={0}
        items={[{ ...entry, legacyServiceMarkId: null, agentIds: [], agentNames: [], renderFacts: (render) => render(cardFacts) }]} />;
}

describe('Connected account sign-in recovery', () => {
    it('says Usage is off on a phone grid card without its usage band', async () => {
        const screen = await renderScreen(<Card compact testID="account" title="Work" identityLabel="work@example.test"
            signedOut={null} legacyServiceId={null} accountId="work" star={null} onOpen={vi.fn()} roles={[]}
            facts={{ ...facts, usage: { kind: 'off' } }} />);
        await measureMountedCollections(screen);
        expect(screen.getTextContent()).toContain(t('connectedServicesSettings.usageOff'));
        expect(screen.getTextContent()).toContain('Work');
    });
    // The card's band is passive on every platform (a native press cannot reach inside it): it says what failed, and
    // the ↻ at the end of the facts line is the one retry.
    const pressTargetsInBand = (screen: Awaited<ReturnType<typeof renderScreen>>) => {
        const band = screen.findHostByTestId('account:chrome.body');
        expect(band).not.toBeNull();
        return band!.findAll((node) => typeof node.props.onPress === 'function').length;
    };

    it.each([
        ['a failed first read', { usage: { kind: 'error', retry: vi.fn(), error: 'Sign in again' }, refresh: null }],
        ['a failed refresh over its last usage', { usage: { kind: 'meters', meters: [], error: 'Refresh failed' }, refresh: vi.fn() }],
    ] as const)('keeps the band passive after %s, ↻ retrying it, ★ and open each their own press', async (_case, failure) => {
        const open = vi.fn();
        const defaults = vi.fn();
        const screen = await renderScreen(<Card
            testID="account" title="Work" identityLabel="work@example.test" roles={[{ key: 'pool:work', label: 'Work pool' }]}
            signedOut={null} legacyServiceId={null} accountId="work"
            star={<IconButton testID="account:defaults" iconName="star" accessibilityLabel="Defaults" onPress={defaults} />}
            onOpen={open} facts={{ ...facts, planLabel: 'Pro', fetchedAt: 1, ...failure }}
        />);
        await measureMountedCollections(screen);
        expect(screen.getTextContent()).toContain('Work pool');
        expect(screen.getTextContent()).toContain('Pro');
        expect(screen.getTextContent()).toContain(failure.usage.error);
        expect(pressTargetsInBand(screen)).toBe(0);
        const retried = failure.refresh ?? (failure.usage.kind === 'error' ? failure.usage.retry : null);
        await screen.pressByTestIdAsync('account:defaults');
        await screen.pressByTestIdAsync('account:refresh');
        expect(defaults).toHaveBeenCalledOnce();
        expect(retried).toHaveBeenCalledOnce();
        expect(open).not.toHaveBeenCalled();
        const openTarget = screen.findAll(node => node.props.accessibilityLabel === 'Work' && typeof node.props.onPress === 'function').at(-1);
        expect(openTarget).toBeDefined();
        await pressTestInstanceAsync(openTarget);
        expect(open).toHaveBeenCalledOnce();
    });

    it('says two pools on the facts line, then how many more, so the line never cuts a name', async () => {
        const screen = await renderScreen(<Card
            testID="account" title="Work" identityLabel={null} signedOut={null} legacyServiceId={null} accountId="work" star={null} onOpen={vi.fn()}
            roles={['Work', 'Night', 'Spare'].map((label) => ({ key: `pool:${label}`, label }))} facts={facts}
        />);
        await measureMountedCollections(screen);
        expect(screen.getTextContent()).toContain('Work · Night · +1');
        expect(screen.getTextContent()).not.toContain('Spare');
    });

    for (const view of ['row', 'card'] as const) {
        it(`${view} explains sign-out once and offers an enabled recovery`, async () => {
            const recover = vi.fn();
            const open = vi.fn();
            const entry: ConnectedAccountIndexEntry = {
                testID: 'account', title: 'Work', identityLabel: null, roles: [],
                signedOut: { reason: 'Signed out', action: 'Sign in again', onSignInAgain: recover },
                legacyServiceId: null, accountId: 'work', star: null, onOpen: open,
            };
            const screen = await renderScreen(view === 'row'
                ? <ConnectedAccountIndexRowView {...entry} facts={facts} now={0} compact />
                : <Card {...entry} facts={facts} />);
            await measureMountedCollections(screen);
            expect(screen.getTextContent().split('Signed out')).toHaveLength(2);
            expect(screen.root.findAll((node) => typeof node.type === 'string' && node.props.name === 'warning')).toHaveLength(1);
            await screen.pressByTestIdAsync('account:sign-in-again');
            expect(recover).toHaveBeenCalledOnce();
            // The Connect sheet hangs from the pressed button, not from the page centre.
            expect(recover).toHaveBeenCalledWith(expect.objectContaining({ kind: 'view' }));
            expect(open).not.toHaveBeenCalled();
        });
    }

    it('keeps a long sign-out reason out of the control beside the account on a phone', async () => {
        const screen = await renderScreen(<ConnectedAccountIndexRowView
            testID="account" title="Claude subscription" identityLabel={null} roles={[]}
            signedOut={{ reason: 'Signed out · sign-in no longer accepted', action: 'Sign in again', onSignInAgain: vi.fn() }}
            legacyServiceId={null} accountId="work" star={null} onOpen={vi.fn()} facts={facts} now={0} compact
        />);
        const row = screen.root.findAll((node) => Boolean(node.props.rightElement))[0]!;
        const beside = await renderScreen(<>{row.props.rightElement}</>);
        expect(beside.findHostByTestId('account:sign-in-again')).not.toBeNull();
        expect(beside.getTextContent()).not.toContain('no longer accepted');
        const text = screen.getTextContent();
        expect(text).toContain('Signed out · sign-in no longer accepted');
        expect(text.indexOf('no longer accepted')).toBeLessThan(text.indexOf('Sign in again'));
    });

    it('opens the account explanation when sign-in cannot run, instead of a disabled sign-in', async () => {
        const open = vi.fn();
        const screen = await renderScreen(<ConnectedAccountIndexRowView
            testID="account" title="Work" identityLabel={null} roles={[]}
            signedOut={{ reason: 'Signed out', action: 'Sign in again', onSignInAgain: null }}
            legacyServiceId={null} accountId="work" star={null} onOpen={open}
            facts={facts} now={0} compact
        />);
        expect(screen.findHostByTestId('account:sign-in-again') !== null).toBe(false);
        await screen.pressByTestIdAsync('account:recovery-details');
        expect(open).toHaveBeenCalledOnce();
    });
});
