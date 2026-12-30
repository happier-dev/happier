import { describe, expect, it } from 'vitest';
import { sealBrokerAnswerV1 } from '@happier-dev/protocol/broker/brokerOAuthV1';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveEd25519KeyPair } from '@happier-dev/protocol/crypto/ed25519';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { openXWingBoxV1WithPortableKem } from '@happier-dev/protocol/crypto/xWingBoxV1';
import { randomBytes, randomUUID } from 'node:crypto';

import { prepareBrokerMachineRepairSetup } from './brokerMachineRepairSetup';
import { brokerMachineRepairOperandContextV1, BROKER_MACHINE_REPAIR_SETUP_ANSWER_V1 } from '@happier-dev/protocol/broker/brokerMachineRepairV1';

const scope = { homeId: 'home', accountId: 'owner', machineId: 'enrolment' };
function publicKey() {
    const bytes = new Uint8Array(51);
    bytes.set(decodeBase64('AAAAC3NzaC1lZDI1NTE5AAAAIA=='));
    bytes.set(deriveEd25519KeyPair(randomBytes(32)).publicKey, 19);
    return 'ssh-ed25519 ' + encodeBase64(bytes);
}

describe('Broker repair setup command', () => {
    it.each(['intact', 'public key substituted', 'answer substituted', 'enrolment substituted'] as const)(
        'handles the authenticated Home reply with %s', async mode => {
            const counterparty = await createXWingDraft11Recipient(randomBytes(32));
            const wrappingKey = { keyId: 'broker-key', publicKey: encodeBase64(counterparty.publicKey, 'base64url') };
            const checked = publicKey();
            const other = publicKey();
            const operationId = randomUUID();
            const result = await prepareBrokerMachineRepairSetup({
                scope, wrappingKey, operationId, randomBytes, brokerId: 'broker', signingPublicKey: 'owner-signer',
                sign: async () => 'test-signature', issuedAt: 1, expiresAt: 2,
                post: async request => {
                    const { keyId, ciphertext } = request.sealedOperand;
                    const boxed = await openXWingBoxV1WithPortableKem({
                        envelope: decodeBase64(ciphertext, 'base64url'), recipient: counterparty,
                        purpose: 'private-deployment-broker', context: brokerMachineRepairOperandContextV1(request, keyId),
                    });
                    expect(boxed).not.toBeNull();
                    const { answerKey } = JSON.parse(new TextDecoder().decode(boxed!));
                    const sealedAnswer = sealBrokerAnswerV1(decodeBase64(answerKey, 'base64url'), operationId,
                        BROKER_MACHINE_REPAIR_SETUP_ANSWER_V1, { ...scope, machineId: mode === 'enrolment substituted' ? 'other' : scope.machineId,
                            publicKey: checked }, randomBytes);
                    return { ok: true, publicKey: mode === 'public key substituted' ? other : checked,
                        sealedAnswer: mode === 'answer substituted' ? encodeBase64(randomBytes(64), 'base64url') : sealedAnswer };
                },
            });
            if (mode === 'intact') expect(result).toEqual({ ok: true, publicKey: checked, command: `sudo "$(command -v happier)" machine repair-access install '${checked}'` });
            else expect(result).toEqual({ ok: false, error: 'setup_proof_invalid' });
        });
});
