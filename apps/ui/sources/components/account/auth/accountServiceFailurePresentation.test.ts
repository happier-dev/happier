import { HomeCarrierPolicyError } from '@happier-dev/cli-common/homeEnrollment';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', async () => {
    const { createTextModuleMock } = await import('@/dev/testkit/mocks/text');
    return createTextModuleMock({ translate: (key) => key });
});

import { ServerFetchReadTimeoutError } from '@/sync/http/client';
import { RetryableServerResponseError } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import type { AccountPostAuthResult } from '@/sync/ops/accountDirectory/completeAccountServicePostAuth';
import { AccountDirectoryRequestError, AccountDirectoryResponseError } from '@/sync/api/accountDirectory/accountDirectoryClient';
import {
    classifyOAuthProviderRejection,
    describeAccountDirectoryMutationFailure,
    describeAccountHomeUnlinkFailure,
    describeAccountPostAuthResultReason,
    describeSignInError,
} from './accountServiceFailurePresentation';

it('keeps the transport cause when the Account Service write gets no reply', () => {
    expect(describeAccountDirectoryMutationFailure(new ServerFetchReadTimeoutError(), 'remove'))
        .toBe('errors.scmOutcomeUnknown');
});

it('keeps a bare HTTP permission refusal on an Account Service write', () => {
    expect(describeAccountDirectoryMutationFailure(new AccountDirectoryRequestError(403), 'set_preferred'))
        .toBe('errors.permissionDenied');
});

it('preserves the unconfirmed outcome when the Home unlink request gets no reply', () => {
    expect(describeAccountHomeUnlinkFailure({ kind: 'failed', error: new ServerFetchReadTimeoutError() }, 'Home B'))
        .toBe('errors.scmOutcomeUnknown');
});

it('preserves the unconfirmed outcome when the Home sends an invalid unlink reply', () => {
    const error = new AccountDirectoryResponseError('home_directory_link_delete');
    expect(describeAccountHomeUnlinkFailure({ kind: 'failed', error }, 'Home B')).toBe('errors.scmOutcomeUnknown');
});

function failure(overrides: Partial<Extract<AccountPostAuthResult, { kind: 'failure' }>>): AccountPostAuthResult {
    return {
        kind: 'failure',
        stage: 'enroll',
        accountCredentialCommitted: true,
        homeCredentialCommitted: false,
        code: { source: 'home', code: 'failed' },
        recovery: 'retry_stage',
        ...overrides,
    };
}

describe('describeAccountPostAuthResultReason', () => {
    it.each(['broker_not_configured', 'broker_operation_unavailable', 'broker_operation_outcome_uncertain'])(
        'reads %s on the way back from the provider as a service that is away', (code) => {
            expect(classifyOAuthProviderRejection(code)).toEqual({ source: 'oauth_callback', code: 'service_unavailable' });
        });

    const context = { signInToHome: false, homeName: 'Home B' };

    it('reads every completed Home outcome with the success copy', () => {
        for (const result of [
            { kind: 'home_entered', homeServerIdentityId: 'srv_b', selection: 'explicit' },
            { kind: 'home_enrolled', homeServerIdentityId: 'srv_b' },
        ] as const) {
            expect(describeAccountPostAuthResultReason(result, context)).toBe('settingsAccount.accountServiceOAuth.success.body');
        }
    });

    it('keeps each typed failure on its own presenter body', () => {
        expect(describeAccountPostAuthResultReason(failure({ code: { source: 'home', code: 'rejected' } }), context))
            .toBe('connect.pairingRejectedBody');
        expect(describeAccountPostAuthResultReason(failure({ code: { source: 'home', code: 'expired' } }), context))
            .toBe('settingsAccount.accountServiceOAuth.errors.expired.body');
        expect(describeAccountPostAuthResultReason(failure({
            code: { source: 'home', code: 'failed', reason: 'native_crypto_worker_unavailable' },
            recovery: 'stop',
        }), context)).toBe('connect.updateRequiredBody');
    });

    it('presents an Account-mode mismatch as a recoverable Home link failure', () => {
        expect(describeAccountPostAuthResultReason(failure({ code: { source: 'directory', code: 'label_mode_mismatch' } }), context))
            .toBe('settingsAccount.accountServiceOAuth.errors.homeLink.body');
    });

    it('applies the recovery-specific reasons over the failure body', () => {
        expect(describeAccountPostAuthResultReason(failure({ recovery: 'reauthenticate_account' }), context))
            .toBe('settingsAccount.accountServiceDiscoveryUnavailableDescription');
        expect(describeAccountPostAuthResultReason(failure({ recovery: 'use_home_auth' }), context))
            .toBe('connect.scanExistingHomeQrBody');
        expect(describeAccountPostAuthResultReason(failure({ recovery: 'use_home_auth' }), { ...context, signInToHome: true }))
            .toBe('settingsAccount.accountServiceOAuth.notLinked.body');
    });
});

it('says the Home did not answer, not the sign-in service, when a Home request got no answer', () => {
    const home = 'https://studio.example.test';
    expect(describeSignInError(new ServerFetchReadTimeoutError(), home)).toEqual({
        title: 'welcome.serverUnavailableTitle',
        body: 'welcome.serverUnavailableBody',
    });
    // The Home answered, but could not reach the service.
    expect(describeSignInError(new RetryableServerResponseError(503, 'unavailable'), home).title)
        .toBe('settingsAccount.accountServiceOAuth.errors.unavailable.title');
});

it('retains the unavailable sign-in copy when carrier admission detects a Home identity mismatch', () => {
    const error = new HomeCarrierPolicyError('identity_mismatch', 'Another Home answered');
    expect(describeSignInError(error)).toEqual({
        title: 'settingsAccount.accountServiceOAuth.errors.unavailable.title',
        body: 'settingsAccount.accountServiceOAuth.errors.unavailable.body',
    });
});
