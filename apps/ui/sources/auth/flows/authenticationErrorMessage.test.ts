import { afterEach, describe, expect, it } from 'vitest';

import { t } from '@/text';
import { adoptHomeProfile, resetServerProfilesRuntimeForTests } from '@/sync/domains/server/serverProfiles';
import { HappyError } from '@/utils/errors/errors';

import { authenticationErrorMessage } from './authenticationErrorMessage';

describe('authenticationErrorMessage', () => {
    it('keeps ordinary hosted-Home signup guidance unchanged', () => {
        const error = new HappyError('closed', false, { kind: 'auth', code: 'signup-disabled', status: 403 });

        expect(authenticationErrorMessage(error, 'https://home.example.test'))
            .toBe(t('errors.signupDisabled'));
    });

    it('explains intentional closed signup for a Personal Home', () => {
        const error = new HappyError('closed', false, { kind: 'auth', code: 'signup-disabled', status: 403 });

        expect(authenticationErrorMessage(error, 'https://home.example.test', { isPersonalHome: true }))
            .toBe(t('personalHome.auth.signupClosed'));
    });

    describe('naming a Home reached through Keep', () => {
        afterEach(() => resetServerProfilesRuntimeForTests());

        it('names the address this device uses, not the advertised one', async () => {
            const advertised = 'https://kept.tailnet.example.ts.net:53443';
            const kept = 'http://127.0.0.1:53288';
            await adoptHomeProfile({
                descriptor: { serverUrl: advertised, canonicalServerUrl: advertised, homeServerIdentityId: 'srv_kept_errors' },
                source: 'url',
                addressSelection: { serverIdentityId: 'srv_kept_errors', enteredUrl: kept, canonicalServerUrl: advertised, useCanonical: false },
            });
            const error = new HappyError('no account', false, { kind: 'auth', code: 'account-not-found', status: 401 });

            expect(authenticationErrorMessage(error, advertised)).toBe(t('errors.recoveryKeyAccountNotFound', { home: kept }));
        });

        it('names an unsaved Home by the address it was given', () => {
            const error = new HappyError('no account', false, { kind: 'auth', code: 'account-not-found', status: 401 });

            expect(authenticationErrorMessage(error, 'https://other.example.test'))
                .toBe(t('errors.recoveryKeyAccountNotFound', { home: 'https://other.example.test' }));
        });
    });
});
