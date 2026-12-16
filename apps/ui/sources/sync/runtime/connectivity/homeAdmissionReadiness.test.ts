import { HomeCarrierPolicyError } from '@happier-dev/cli-common/homeEnrollment';
import { acquireHomeCarrierByPolicy } from '@happier-dev/cli-common/homeEnrollment';
import { describe, expect, it } from 'vitest';

import { resolveHomeAdmissionConnectionSummary } from '@/components/navigation/connectionStatus/resolveHomeConnectionSummary';

import { homeAdmissionCarrierVerdict, readHomeOpenFailure } from './homeAdmissionReadiness';
import { fetchAccountEncryptionIdentity } from '@/sync/api/account/apiAccountEncryptionMode';
import { ServerScopedTransportUnavailableError } from '@/sync/runtime/homeCarrier';
import { HOME_IDENTITY_MISMATCH_AUTH_CODE } from '@/auth/flows/authenticationFailure';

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

describe('a failed switch to another Home', () => {
    const readFailure = async (respond: () => Promise<Response>) => readHomeOpenFailure(
        await fetchAccountEncryptionIdentity({ token: 'token', secret: 'secret' }, { usage: 'fresh-authority', request: respond })
            .then(() => { throw new Error('Expected the Account read to fail'); }, (error: unknown) => error));

    it.each([
        { answer: 'has no Account route (an older Home)', status: 404, verdict: { kind: 'update_required', requirement: { component: 'server' }, retryable: false } },
        { answer: 'refuses the sign-in', status: 401, verdict: { kind: 'auth_failed', code: 'unauthorized', retryable: false } },
        { answer: 'is overloaded', status: 503, verdict: { kind: 'transient', retryable: true } },
    ])('keeps the cause when the Home $answer', async ({ status, verdict }) => {
        expect(await readFailure(async () => new Response('{}', { status }))).toMatchObject(verdict);
    });

    it('keeps a missing transport apart from an attempt no owner explains', () => {
        expect(readHomeOpenFailure(new ServerScopedTransportUnavailableError())).toMatchObject({ kind: 'unavailable', code: 'transport_unavailable' });
        expect(readHomeOpenFailure(new Error('storage closed'))).toEqual({ kind: 'failed', code: 'restore_failed', retryable: true });
    });
});
