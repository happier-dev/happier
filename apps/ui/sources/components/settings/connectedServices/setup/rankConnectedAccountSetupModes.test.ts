import { describe, expect, it } from 'vitest';

import type { PluginConnectedAccountAuthenticationModeV2 } from '@happier-dev/protocol/connect/plugin-connected-account-authentication-v2';

import { filterConnectedAccountSetupModesByKind, rankConnectedAccountSetupModes, resolveConnectedAccountLeadModeId, resolveConnectedAccountSetupMode } from './rankConnectedAccountSetupModes';

type Mode = Pick<PluginConnectedAccountAuthenticationModeV2, 'id' | 'kind'>;
const mode = (id: string, kind: Mode['kind']): Mode => ({ id, kind });

describe('rankConnectedAccountSetupModes', () => {
    it('keeps only the methods whose credential the use accepts, and all of them when none would be left', () => {
        const device = mode('device', 'oauthDeviceCode');
        const key = mode('key', 'manual');
        const saved = { ...mode('saved-login', 'manual'), credentialOrigin: 'native_import' };
        expect(filterConnectedAccountSetupModesByKind([device, saved, key], ['token'])).toEqual([key]);
        expect(filterConnectedAccountSetupModesByKind([device, saved, key], ['oauth'])).toEqual([device, saved]);
        expect(filterConnectedAccountSetupModesByKind([device, saved, key], undefined)).toHaveLength(3);
        expect(filterConnectedAccountSetupModesByKind([device], ['token'])).toEqual([device]);
        // A method that names its own credential kind is taken at its word.
        const pastedLogin = { ...mode('pasted-login', 'manual'), credentialKind: 'oauth' as const };
        expect(filterConnectedAccountSetupModesByKind([pastedLogin, key], ['oauth'])).toEqual([pastedLogin]);
    });

    it('recommends the sign-in that works from any device first: a code, then a browser, then pasting a key', () => {
        const ranked = rankConnectedAccountSetupModes([
            mode('setup-token', 'manual'),
            mode('oauth', 'oauthAuthorizationCode'),
            mode('device', 'oauthDeviceCode'),
        ]);

        expect(ranked.map((entry) => [entry.mode.id, entry.recommended])).toEqual([
            ['device', true],
            ['oauth', false],
            ['setup-token', false],
        ]);
    });

    it('leads with the method a caller names, recommended, and keeps the rest in their ranked order (R21-D6)', () => {
        const modes = [mode('device', 'oauthDeviceCode'), mode('token', 'manual'), mode('oauth', 'oauthAuthorizationCode')];
        expect(rankConnectedAccountSetupModes(modes, 'token').map((entry) => [entry.mode.id, entry.recommended])).toEqual([
            ['token', true],
            ['device', false],
            ['oauth', false],
        ]);
        expect(resolveConnectedAccountSetupMode(modes, null, 'token')?.id).toBe('token');
        // A chosen method still wins; a lead the service does not declare changes nothing.
        expect(resolveConnectedAccountSetupMode(modes, 'oauth', 'token')?.id).toBe('oauth');
        expect(rankConnectedAccountSetupModes(modes, 'missing').map((entry) => entry.mode.id)).toEqual(['device', 'oauth', 'token']);
    });

    it('lets a method that can start at once lead over one that first needs the person’s own OAuth client', () => {
        const modes = [mode('oauth', 'oauthAuthorizationCode'), mode('import', 'manual'), mode('token', 'manual')];
        const needsOwnClient = (candidate: Mode) => candidate.id === 'oauth';
        expect(resolveConnectedAccountLeadModeId(modes, null, 'token', needsOwnClient)).toBe('token');
        // The declared default can be that sign-in itself: the next in rank leads.
        expect(resolveConnectedAccountLeadModeId(modes, 'oauth', 'oauth', needsOwnClient)).toBe('import');
        // Nothing to change when the leading method can start, or when there is no other method.
        expect(resolveConnectedAccountLeadModeId(modes, null, 'token', () => false)).toBeNull();
        expect(resolveConnectedAccountLeadModeId([modes[0]!], null, 'oauth', needsOwnClient)).toBeNull();
    });

    it('recommends nothing when there is only one way to sign in, and keeps the declared order within a kind', () => {
        expect(rankConnectedAccountSetupModes([mode('api-key', 'manual')]).map((entry) => entry.recommended)).toEqual([false]);
        expect(rankConnectedAccountSetupModes([mode('a', 'manual'), mode('b', 'manual')]).map((entry) => entry.mode.id)).toEqual(['a', 'b']);
    });
});
