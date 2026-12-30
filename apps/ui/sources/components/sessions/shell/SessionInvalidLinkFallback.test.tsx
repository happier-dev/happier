import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';

installSettingsViewCommonModuleMocks({ storage: 'real' });
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const { InjectedAuthProvider } = await import('@/auth/context/AuthContext');
const { t } = await import('@/text');
const { SessionInvalidLinkFallback } = await import('./SessionInvalidLinkFallback');
const { primeServerFeaturesSnapshot } = await import("@/sync/api/capabilities/serverFeaturesClient");

beforeEach(async () => { await homes.reset(); });
afterEach(standardCleanup);

describe('Session Home chooser', () => {
    it('uses the shared Home label and leaves addresses in secondary metadata', async () => {
        const address = 'https://home.example.test';
        const unnamedId = await homes.addHome({ name: 'home.example.test', serverUrl: address, accountId: 'chooser-account' });
        const namedId = await homes.addHome({ name: 'Studio', serverUrl: 'https://studio.example.test', accountId: 'chooser-account' });
        const features = {
            ...createRootLayoutFeaturesResponse(),
            homePresentation: { v: 1 as const, displayName: 'Published studio' },
        };
        primeServerFeaturesSnapshot({ serverId: namedId, snapshot: { status: 'ready', features } });
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <SessionInvalidLinkFallback sessionId="unresolved-session" candidateServerIds={[unnamedId, namedId, 'unknown-home']} />
            </InjectedAuthProvider>,
        );
        const text = screen.getTextContent();
        expect(text).toContain(t('common.homeProductName'));
        expect(text).toContain('Published studio');
        expect(text).not.toContain('unknown-home');
        expect(text).toContain(address);
        const renderedLabels = screen.findAllByType('Text' as never).map((node) => node.props.children);
        expect(renderedLabels).not.toContain('home.example.test');
    });
});

describe('A Session page this sign-in cannot open', () => {
    it.each(['team_authentication_required', 'team_authentication_unavailable'] as const)('leads to the sign-in of the Team that shares the Session on its own Home for %s', async (cause) => {
        const serverId = await homes.addHome({ name: 'Studio', serverUrl: 'https://studio.example.test', accountId: 'member' });
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <SessionInvalidLinkFallback hydration={{ kind: 'missing', sessionId: 's1', serverId,
                    cause, signInTeamId: 'team-acme' }} />
            </InjectedAuthProvider>,
        );
        expect(screen.getTextContent()).toContain(t('teams.entry.ssoRequiredTitle'));
        expect(screen.findByTestId('session-invalid-link')).toBeNull();
        await screen.pressByTestIdAsync('session-team-sign-in-required-action');
        const { router } = await import('expo-router');
        expect(router.push).toHaveBeenCalledOnce();
        const target = new URL(String(vi.mocked(router.push).mock.calls[0]![0]), 'https://app.example.test');
        expect(target.pathname).toBe('/teams/team-acme/sign-in');
        expect(target.searchParams.get('serverId')).toBe(serverId);
    });

    it('shows the encryption requirement for a Session the device cannot open', async () => {
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <SessionInvalidLinkFallback hydration={{ kind: 'missing', sessionId: 's1', cause: 'client_e2ee_required' }} />
            </InjectedAuthProvider>,
        );
        expect(screen.findByTestId('session-content-unavailable')).toBeTruthy();
        expect(screen.getTextContent()).toContain(t('settingsAccount.requireE2ee'));
    });

    it('says a Session was deleted or closed to this person, not that the link is wrong, and leads back', async () => {
        const screen = await renderScreen(
            <InjectedAuthProvider credentials={null}>
                <SessionInvalidLinkFallback hydration={{ kind: 'missing', sessionId: 's1', cause: 'not_found' }} />
            </InjectedAuthProvider>,
        );
        expect(screen.getTextContent()).toContain(t('errors.sessionDeleted'));
        expect(screen.getTextContent()).not.toContain(t('session.invalidLinkTitle'));
        await screen.pressByTestIdAsync('session-invalid-link.back');
        const { router } = await import('expo-router');
        expect(router.replace).toHaveBeenCalledExactlyOnceWith('/');
    });
});
