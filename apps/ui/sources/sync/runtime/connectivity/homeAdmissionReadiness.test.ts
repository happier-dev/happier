import { HomeCarrierPolicyError } from '@happier-dev/cli-common/homeEnrollment';
import { acquireHomeCarrierByPolicy } from '@happier-dev/cli-common/homeEnrollment';
import { AccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { describe, expect, it } from 'vitest';

import { resolveHomeAdmissionConnectionSummary } from '@/components/navigation/connectionStatus/resolveHomeConnectionSummary';
import { resolveHomeAdmissionFailureCopy } from '@/components/navigation/connectionStatus/homeAdmissionFailureCopy';
import { t } from '@/text';

import { homeAdmissionCarrierVerdict, readHomeOpenFailure } from './homeAdmissionReadiness';
import { fetchAccountEncryptionIdentity, fetchAccountEncryptionMode } from '@/sync/api/account/apiAccountEncryptionMode';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { HomeClientCertificateTransportError } from '@/sync/runtime/homeClientCertificates/types';
import { HOME_IDENTITY_MISMATCH_AUTH_CODE } from '@/auth/flows/authenticationFailure';
import { SERVER_UNREACHABLE_ERROR_CODE } from './transientConnectivityErrors';

describe('cold Home carrier refusal', () => {
    it('keeps the policy owner’s invalid preference as a refusal without Retry', async () => {
        const result = await acquireHomeCarrierByPolicy({
            applicationCarrierEligibility: 'automatic',
            preferredTransport: 'iroh',
            descriptor: { v: 1, homeServerIdentityId: 'srv_preference',
                canonicalServerUrl: 'https://preference.example.test', revision: 1,
                endpoints: [{ kind: 'https', url: 'https://preference.example.test' }] },
            async acquireIroh() { throw new Error('Preference must be checked first'); },
            classifyFailure: () => { throw new Error('Preference is a policy refusal'); },
        });
        if (result.kind !== 'fail_closed') throw new Error('Expected a policy refusal');
        const verdict = homeAdmissionCarrierVerdict(result);
        expect(verdict).toEqual({ kind: 'fail_closed', code: 'invalid_preference', fallbackAllowed: false, retryable: false });
        expect(resolveHomeAdmissionConnectionSummary(verdict)?.action).toBe('none');
    });

    it.each([true, false])('preserves a typed fail_closed result with fallbackAllowed=%s', fallbackAllowed => {
        const verdict = homeAdmissionCarrierVerdict({
            kind: 'fail_closed', fallbackAllowed,
            error: new HomeCarrierPolicyError('identity_mismatch', 'Details belong to the transport owner'),
        });
        expect(verdict).toEqual({ kind: 'fail_closed', code: HOME_IDENTITY_MISMATCH_AUTH_CODE, fallbackAllowed, retryable: false });
        expect(resolveHomeAdmissionConnectionSummary(verdict)?.action).toBe('none');
    });
});

describe('a gateway that asks for a certificate', () => {
    it('keeps the certificate cause of a refused address instead of a bare policy refusal', () => {
        const verdict = homeAdmissionCarrierVerdict({ kind: 'fail_closed', fallbackAllowed: false,
            error: new HomeClientCertificateTransportError('client_certificate_expired') });
        expect(verdict).toEqual({ kind: 'refused', code: 'client_certificate_expired', retryable: false });
    });

    it.each([
        { page: 'No required SSL certificate was sent', code: 'client_certificate_required', title: 'homesJourneys.certificate.requiredTitle' },
        { page: 'The SSL certificate error', code: 'client_certificate_rejected', title: 'homesJourneys.certificate.rejectedTitle' },
    ] as const)('names the cause its page gives to a saved sign-in: $code', async ({ page, code, title }) => {
        const error = await fetchAccountEncryptionIdentity({ token: 'token', secret: 'secret' }, {
            usage: 'fresh-authority',
            request: async () => new Response(`<html><body><h1>400 Bad Request</h1>${page}</body></html>`,
                { status: 400, headers: { 'Content-Type': 'text/html' } }),
        }).then(() => { throw new Error('Expected the Account read to fail'); }, (cause: unknown) => cause);
        const verdict = readHomeOpenFailure(error);
        expect(verdict).toEqual({ kind: 'refused', code, retryable: false });
        expect(resolveHomeAdmissionFailureCopy(verdict, { home: 'Home', place: 'Home' }).title).toBe(t(title));
    });
});

describe('a failed switch to another Home', () => {
    const readFailure = async (respond: () => Promise<Response>) => readHomeOpenFailure(
        await fetchAccountEncryptionIdentity({ token: 'token', secret: 'secret' }, { usage: 'fresh-authority', request: respond })
            .then(() => { throw new Error('Expected the Account read to fail'); }, (error: unknown) => error));

    it.each([
        { answer: 'has no Account route (an older Home)', status: 404, verdict: { kind: 'update_required', requirement: { component: 'server' }, retryable: false } },
        { answer: 'refuses the sign-in', status: 401, body: { error: 'invalid_token' }, verdict: { kind: 'auth_failed', code: 'unauthorized', retryable: false } },
        { answer: 'is overloaded', status: 503, verdict: { kind: 'transient', retryable: true } },
    ])('keeps the cause when the Home $answer', async ({ status, body, verdict }) => {
        expect(await readFailure(async () => Response.json(body ?? {}, { status }))).toMatchObject(verdict);
    });

    it.each([false, true])('shows the Home as unreachable for a gateway 401 (legacy mode route: %s)', async (legacy) => {
        const request = async () => Response.json({ error: 'access_denied' }, { status: 401 });
        const verdict = legacy ? readHomeOpenFailure(await fetchAccountEncryptionMode({ token: 'token', secret: 'secret' }, { request })
            .then(() => { throw new Error('Expected the Account read to fail'); }, (error: unknown) => error))
            : await readFailure(request);
        expect(verdict).toEqual({ kind: 'offline', code: SERVER_UNREACHABLE_ERROR_CODE, retryable: true });
        expect(resolveHomeAdmissionConnectionSummary(verdict)?.action).toBe('retry');
    });

    it('keeps the device fail-closed refusal of an unverified downgrade as a sign-in-again cause with its own words', () => {
        const verdict = readHomeOpenFailure(new AccountModeDowngradeUnverifiedError());
        expect(verdict).toEqual({ kind: 'auth_failed', code: 'account_mode_downgrade_unverified', retryable: false });
        expect(resolveHomeAdmissionConnectionSummary(verdict)?.action).toBe('restore');
        expect(resolveHomeAdmissionFailureCopy(verdict, { home: 'Home', place: 'Home' })).toMatchObject({
            reason: t('server.homes.accountModeDowngradeUnverifiedDescription'),
            diagnosticCode: 'account_mode_downgrade_unverified',
        });
    });

    it('keeps a missing transport apart from an attempt no owner explains', () => {
        expect(readHomeOpenFailure(new ServerScopedTransportUnavailableError())).toMatchObject({ kind: 'unavailable', code: 'transport_unavailable' });
        expect(readHomeOpenFailure(new Error('storage closed'))).toEqual({ kind: 'failed', code: 'restore_failed', retryable: true });
    });
});
