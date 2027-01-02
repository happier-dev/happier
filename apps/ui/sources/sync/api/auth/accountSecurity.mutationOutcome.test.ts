import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from '@happier-dev/protocol/auth/accountPasswordCredential';
import { describe, expect, it } from 'vitest';

import type { ServerFetch } from '@/sync/http/client';
import { HappyError } from '@/utils/errors/errors';
import { submitAccountPasswordChange, changeAccountSignInEmail, fetchAccountSecurity } from './accountSecurity';

const input = { v: 1, kind: 'plain', expectedCredentialRevision: 4, currentAuthKey: 'A'.repeat(43), newPasswordKey: { kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authKey: 'A'.repeat(43) } } as const;

describe('Account Security mutation transport settlement', () => {
    it.each([false, true])('classifies transport loss from the canonical issued witness: %s', async (issued) => {
        // HTTP is the system boundary; the mutation adapter and classifier stay real.
        const failure = new TypeError('Network request failed');
        const request: ServerFetch = async (_path, _init, options) => {
            if (issued) options?.onIssued?.();
            throw failure;
        };
        if (issued) {
            await expect(submitAccountPasswordChange(request, input)).rejects.toMatchObject({ code: 'outcome_unknown' });
        } else {
            await expect(submitAccountPasswordChange(request, input)).rejects.toBe(failure);
        }
    });

    it('preserves a known Home refusal after issue', async () => {
        const request: ServerFetch = async (_path, _init, options) => {
            options?.onIssued?.();
            return Response.json({ error: 'credential_revision_conflict' }, { status: 409 });
        };
        await expect(submitAccountPasswordChange(request, input)).rejects.toMatchObject({
            code: 'credential_revision_conflict', status: 409,
        });
    });

    it.each([
        [503, { error: 'database_transaction_timeout', statusCode: 503, transactionOutcome: 'rolled_back' }, 'database_transaction_timeout'],
        [429, { statusCode: 429, error: 'Too Many Requests' }, 'rate_limited'],
    ])('preserves a definite HTTP %s refusal for password and email changes', async (status, body, code) => {
        const request: ServerFetch = async (_path, _init, options) => {
            options?.onIssued?.();
            return Response.json(body, { status });
        };
        for (const result of [
            () => submitAccountPasswordChange(request, input),
            () => changeAccountSignInEmail(request, { verificationToken: 'verification-token' }),
        ]) {
            await expect(result()).rejects.toMatchObject({ status, code });
        }
    });

    it('keeps a malformed successful mutation acknowledgement uncertain', async () => {
        const request: ServerFetch = async (_path, _init, options) => {
            options?.onIssued?.();
            return Response.json({ v: 1, status: 'not-a-verdict' });
        };
        await expect(submitAccountPasswordChange(request, input)).rejects.toMatchObject({ code: 'outcome_unknown' });
    });

    it.each([
        [503, '{"error":"database_transaction_timeout","statusCode":503}'],
        [502, '<html>proxy unavailable</html>'],
        [500, '{"error":"internal_server_error"}'],
        [200, '{'],
    ])('keeps a lost mutation verdict uncertain for HTTP %s', async (status, body) => {
        const request: ServerFetch = async (_path, _init, options) => {
            options?.onIssued?.();
            return new Response(body, { status });
        };
        await expect(submitAccountPasswordChange(request, input)).rejects.toMatchObject({ code: 'outcome_unknown' });
    });

    it('allows added Account Security answer fields and refuses added password KDF parameters', async () => {
        const projection = {
            v: 1,
            encryptionMode: 'plain',
            nativeEmail: 'person@example.test',
            password: { status: 'enrolled', revision: 4, kdf: input.newPasswordKey.kdf },
        };
        const additive: ServerFetch = async () => Response.json({
            ...projection,
            futureProjectionField: true,
            password: { ...projection.password, futureStatusField: true },
        });
        await expect(fetchAccountSecurity(additive)).resolves.toEqual(projection);

        const unknownKdf: ServerFetch = async () => Response.json({
            ...projection,
            password: { ...projection.password, kdf: { ...projection.password.kdf, futureParameter: 1 } },
        });
        await expect(fetchAccountSecurity(unknownKdf)).rejects.toMatchObject({
            issues: [expect.objectContaining({ code: 'unrecognized_keys', path: ['password', 'kdf'], keys: ['futureParameter'] })],
        });
    });

    it('does not treat a failed projection read as a mutation', async () => {
        const failure = new HappyError('unavailable', true, { kind: 'server', status: 503 });
        const request: ServerFetch = async (_path, _init, options) => {
            options?.onIssued?.();
            throw failure;
        };
        await expect(fetchAccountSecurity(request)).rejects.toBe(failure);
    });

    it('keeps sign-in email completion uncertain after its acknowledgement is lost', async () => {
        const request: ServerFetch = async (_path, _init, options) => {
            options?.onIssued?.();
            throw new TypeError('Network request failed');
        };
        await expect(changeAccountSignInEmail(request, { verificationToken: 'verification-token' }))
            .rejects.toMatchObject({ code: 'outcome_unknown' });
    });

    it('does not issue a cancelled mutation', async () => {
        const controller = new AbortController();
        controller.abort();
        let requested = false;
        const request: ServerFetch = async () => { requested = true; return Response.json({ v: 1, status: 'updated' }); };
        await expect(submitAccountPasswordChange(request, input, controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
        expect(requested).toBe(false);
    });
});
