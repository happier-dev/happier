import tweetnacl from 'tweetnacl';
import { ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_TOKEN_UTF8_BYTES } from '@happier-dev/protocol/auth/accountDirectory';
import { sealBoxBundle } from '@happier-dev/protocol/crypto/boxBundle';
import { readHomeEnrollmentTokenRecipient } from '@happier-dev/protocol/crypto/homeEnrollmentTokenRecipient';
import { sealHomeEnrollmentTokenOther } from '@happier-dev/protocol/crypto/homeEnrollmentTokenOther';
import { sealHomeQrProvisioningResponseV2, type HomeQrInviteV2 } from '@happier-dev/protocol/crypto/qrProvisioningV2';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';

export async function sealHomeQrTokenForTest(
    homeId: string,
    pairId: string,
    requesterPublicKey: string,
    token: string,
    homeAccountId: string,
) {
    const recipient = readHomeEnrollmentTokenRecipient(requesterPublicKey);
    if (!recipient) throw new Error('Invalid QR test requester key');
    const { publicKey, profile } = recipient;
    const plaintext = new TextEncoder().encode(token);
    const envelope = profile === 'xwing-other'
        ? await sealHomeEnrollmentTokenOther({
            purpose: 'qr-token',
            admission: { homeId, accountId: homeAccountId, admissionId: pairId },
            maxPlaintextBytes: ACCOUNT_DIRECTORY_MAX_HOME_LOGIN_TOKEN_UTF8_BYTES,
            plaintext,
            recipientPublicKey: publicKey,
            randomBytes: tweetnacl.randomBytes,
        })
        : sealBoxBundle({ plaintext, recipientPublicKey: publicKey, randomBytes: tweetnacl.randomBytes });
    return {
        ...(profile === 'xwing-other' ? { homeAccountId } : {}),
        tokenEncrypted: encodeBase64(envelope),
    };
}

export async function makeAuthorizedHomeQrResponseForTests(
    invite: HomeQrInviteV2,
    requesterPublicKey: string,
    token: string,
    material: Parameters<typeof sealHomeQrProvisioningResponseV2>[1] = { type: 'tokenOnly' },
    homeAccountId = 'home-account',
) {
    const homeId = invite.home.homeServerIdentityId;
    const sealed = await sealHomeQrTokenForTest(homeId, invite.pairId, requesterPublicKey, token, homeAccountId);
    const provisioning = sealHomeQrProvisioningResponseV2({
        direction: invite.direction,
        pairId: invite.pairId,
        homeServerIdentityId: homeId,
        requesterPublicKey: decodeBase64(requesterPublicKey),
        qrSecret: decodeBase64(invite.qrSecretBase64Url, 'base64url'),
        issuedAtMs: invite.issuedAtMs,
        expiresAtMs: invite.expiresAtMs,
    }, material, tweetnacl.randomBytes);
    return {
        state: 'authorized',
        ...sealed,
        response: encodeBase64(provisioning),
    };
}
