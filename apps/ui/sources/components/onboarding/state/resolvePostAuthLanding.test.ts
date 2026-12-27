import { Dimensions, Platform } from 'react-native';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

import { captureTerminalConnect } from '@/auth/terminal/terminalConnectContinuation';
import { isHomeArrivalMotionPending } from '@/components/hub/homeArrival';
import { getActiveServerSnapshot, upsertAndActivateServer } from '@/sync/domains/server/serverRuntime';

import { clearPendingTerminalConnect } from '@/sync/domains/pending/pendingTerminalConnect';
import { storage } from '@/sync/domains/state/storage';
import {
    getAppliedActiveServerSnapshot,
    isAppliedActiveServerRuntimeAvailable,
    publishAppliedActiveServerSnapshot,
} from '@/sync/runtime/orchestration/appliedActiveServerRuntime';

import { resolvePostAuthLanding } from './resolvePostAuthLanding';

describe('post-authentication landing', () => {
    beforeEach(() => {
        vi.spyOn(Dimensions, 'get').mockReturnValue({ width: 1440, height: 900, scale: 1, fontScale: 1 });
    });
    afterEach(() => vi.restoreAllMocks());
    it('navigation follows the Team owner continuation without revealing Home or arming the tour', () => {
        const replace = vi.fn();
        const revealHome = vi.fn();
        resolvePostAuthLanding({
            replace, revealHome,
            teamContinuation: '/join/example-invitation',
            returnTo: '/auth/email/verify?token=other',
        });
        expect(replace.mock.calls).toEqual([['/join/example-invitation']]);
        expect(revealHome).not.toHaveBeenCalled();
        expect(isHomeArrivalMotionPending()).toBe(false);
    });

    it('lands a phone on the root tab shell rather than the pushed Home detail', () => {
        vi.mocked(Dimensions.get).mockReturnValue({ width: 390, height: 844, scale: 1, fontScale: 1 });
        const replace = vi.fn();
        resolvePostAuthLanding({ replace });
        expect(replace.mock.calls).toEqual([['/']]);
    });

    it('preserves the admitted destination and its opaque query bytes', () => {
        const replace = vi.fn();
        const returnTo = '/auth/email/reset?home=https%3A%2F%2Fexample.test&token=demo%2Bopaque%2Fvalue';
        resolvePostAuthLanding({ replace, returnTo });
        expect(replace.mock.calls).toEqual([[returnTo]]);
    });

    it('falls back to Home on an inadmissible return and settles when there is no motion stage', () => {
        const replace = vi.fn();
        const revealHome = vi.fn(() => expect(isHomeArrivalMotionPending()).toBe(true));
        resolvePostAuthLanding({ replace, revealHome, returnTo: '//other.example.test/path' });
        expect(revealHome).toHaveBeenCalledTimes(1);
        expect(replace).not.toHaveBeenCalled();
        expect(isHomeArrivalMotionPending()).toBe(false);
    });

    it('arms the same Home arrival when sign-in completes on a separate callback route', () => {
        const replace = vi.fn(() => expect(isHomeArrivalMotionPending()).toBe(true));
        resolvePostAuthLanding({ replace });
        expect(replace.mock.calls).toEqual([['/']]);
        expect(isHomeArrivalMotionPending()).toBe(false);
    });

    it("leads a sign-in on the company's Home to the Team its policy names, and nowhere else", async () => {
        const teamId = 'b3f0c9d2-6a41-4c53-9d0a-0f2f6f0f7a11';
        await upsertAndActivateServer({ serverUrl: 'https://home.example.test', name: 'Company', scope: 'device' });
        vi.stubGlobal('isTauri', true);
        vi.stubGlobal('document', {});
        const land = (home: string, input: Partial<Parameters<typeof resolvePostAuthLanding>[0]> = {}) => {
            vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), __HAPPIER_WEB_RUNTIME_CONFIG__: {
                organizationPolicyJson: JSON.stringify({ schemaVersion: 4, organization: 'Example', home: { url: home, locked: false, team: teamId } }),
            } });
            const replace = vi.fn();
            resolvePostAuthLanding({ replace, ...input });
            return replace.mock.calls;
        };
        const previousScope = storage.getState().profileScope;
        const previousAppliedHome = getAppliedActiveServerSnapshot();
        const previousAvailability = isAppliedActiveServerRuntimeAvailable();
        try {
            const team = `/teams/${teamId}/sign-in?serverId=${encodeURIComponent(getActiveServerSnapshot().serverId)}`;
            expect(land('https://home.example.test')).toEqual([[team]]);
            // Welcome's own way back through a provider or a certificate is Home; nobody chose it.
            expect(land('https://home.example.test', { returnTo: '/' })).toEqual([[team]]);
            // Ask Happier continues on Home itself.
            expect(land('https://home.example.test', { continuation: '/' })).toEqual([['/']]);
            // The person's own destination wins, and another Home keeps its ordinary landing.
            expect(land('https://home.example.test', { returnTo: '/settings' })).toEqual([['/settings']]);
            expect(land('https://other.example.test')).toEqual([['/']]);

            captureTerminalConnect({
                publicKeyB64Url: 'AQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQE',
                serverIdentityId: 'srv_company_home',
                serverUrl: 'https://home.example.test',
            });
            const snapshot = getActiveServerSnapshot();
            storage.setState({ profileScope: { serverId: snapshot.serverId, accountId: 'signed-in-account' } });
            publishAppliedActiveServerSnapshot(snapshot);
            const connect = Platform.OS === 'web' ? '/terminal/connect' : '/terminal';
            // Email can finish without a return URL. An OAuth round trip from Welcome returns to '/'.
            expect.soft(land('https://home.example.test')).toEqual([[connect]]);
            expect.soft(land('https://home.example.test', { returnTo: '/' })).toEqual([[connect]]);
            expect(land('https://other.example.test')).toEqual([[connect]]);
            expect(land('https://home.example.test', { teamContinuation: '/join/example-invitation' })).toEqual([['/join/example-invitation']]);
            expect(land('https://home.example.test', { returnTo: team })).toEqual([[team]]);
            expect(land('https://home.example.test', { continuation: '/' })).toEqual([['/']]);
            expect(land('https://home.example.test', { resumePendingTerminal: false })).toEqual([[team]]);
        } finally {
            clearPendingTerminalConnect();
            storage.setState({ profileScope: previousScope });
            publishAppliedActiveServerSnapshot(previousAppliedHome, previousAvailability);
            vi.unstubAllGlobals();
        }
    });
});
