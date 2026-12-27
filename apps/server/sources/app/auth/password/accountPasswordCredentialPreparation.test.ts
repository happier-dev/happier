import { passwordSignInFixture, passwordSignInFixtureBytes } from "@/testkit/passwordSignInFixture";
import { describe, expect, it } from 'vitest';
import {
    prepareE2eeAccountPasswordCredentialV1,
    preparePlainAccountPasswordCredentialV1,
    verifyAccountPasswordAuthenticationKey,
} from './accountPasswordCredentialPreparation';

describe('account password credential preparation', () => {
    it('salts each verifier and accepts only the matching derived authentication key', async () => {
        const material = passwordSignInFixture('correct key');
        const first = await preparePlainAccountPasswordCredentialV1(material);
        const second = await preparePlainAccountPasswordCredentialV1(material);

        expect(first.credential.kdf).toEqual(material.kdf);
        expect(first.credential.authVerifier.hash.salt).not.toBe(second.credential.authVerifier.hash.salt);
        await expect(verifyAccountPasswordAuthenticationKey(first.credential, passwordSignInFixtureBytes('correct key'))).resolves.toBe(true);
        await expect(verifyAccountPasswordAuthenticationKey(first.credential, passwordSignInFixtureBytes('different key'))).resolves.toBe(false);
    });

    it('rejects a malformed E2EE envelope', async () => {
        expect(await prepareE2eeAccountPasswordCredentialV1({
            envelope: {} as never,
            authKey: 'A'.repeat(43),
        })).toEqual({ ok: false, reason: 'invalid_envelope' });
    });
});
