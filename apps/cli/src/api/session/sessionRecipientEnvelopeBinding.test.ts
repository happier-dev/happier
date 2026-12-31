import { describe, expect, it } from 'vitest';
import { encodeBase64, signAccountContentKeyBindingV1 } from '@happier-dev/protocol';
import { sealPreparedSessionGrantRecipientV1 } from '@happier-dev/protocol/sessions/access/sessionRecipientEnvelopeBindingV1';
import tweetnacl from 'tweetnacl';

const recipientAccountId = 'recipient-account';

function classicalBinding() {
    const content = tweetnacl.box.keyPair();
    const signing = tweetnacl.sign.keyPair();
    const signature = signAccountContentKeyBindingV1({
        accountSigningSecretKey: signing.secretKey,
        contentPublicKey: content.publicKey,
    });
    const preparation = {
        kind: 'legacy',
        recipientAccountId,
        recipientEd25519Pk: encodeBase64(signing.publicKey, 'base64url'),
        contentPublicKey: encodeBase64(content.publicKey),
        contentPublicKeySig: encodeBase64(signature),
    };
    return preparation;
}

function seal(prepared: unknown, dataKey = tweetnacl.randomBytes(32)) {
    return sealPreparedSessionGrantRecipientV1({
        prepared, accountId: recipientAccountId, homeId: 'home', dataKey, randomBytes: tweetnacl.randomBytes,
    });
}

describe('sealPreparedSessionGrantRecipientV1', () => {
    it('refuses a prepared recipient with only a classical binding', async () => {
        await expect(seal(classicalBinding())).rejects.toMatchObject({ code: 'session_access_invalid_recipient_envelope' });
    });

    it.each(['encryption_setup_required', 'plain_account', 'encryption_inconsistent'] as const)(
        'keeps %s key-free', async (reason) => {
            await expect(seal({ kind: 'unavailable', recipientAccountId, reason })).resolves.toBeUndefined();
        },
    );

    it('rejects a stale classical binding, the wrong Account, and shapes without a selected arm', async () => {
        const preparation = classicalBinding();
        for (const invalid of [
            { ...preparation, contentPublicKey: encodeBase64(tweetnacl.box.keyPair().publicKey) },
            { kind: 'unavailable', recipientAccountId: 'other-account', reason: 'encryption_setup_required' },
            { user: { id: recipientAccountId } },
        ]) {
            await expect(seal(invalid)).rejects.toMatchObject({ code: 'session_access_invalid_recipient_envelope' });
        }
    });
});
