import {
    sealTerminalProvisioningV3Response,
    sealTerminalProvisioningV3TokenOnlyPayload,
    sealTerminalProvisioningV3Payload,
    type TerminalProvisioningV2Response,
} from '@happier-dev/protocol/crypto/terminalProvisioningV2';

import { getRandomBytes } from '@/platform/cryptoRandom';

export function buildTerminalProvisioningV3Response(
    params: Omit<Parameters<typeof sealTerminalProvisioningV3Response>[0], 'randomBytes'>,
    material: TerminalProvisioningV2Response,
): Uint8Array {
    return sealTerminalProvisioningV3Response({ ...params, randomBytes: getRandomBytes }, material);
}

export function buildTerminalResponseV3(params: Readonly<{
    contentPrivateKey: Uint8Array;
    contentRoot: Uint8Array;
    terminalEphemeralPublicKey: Uint8Array;
    pairingSecret: Uint8Array;
    createdAtMs: number;
    expiresAtMs: number;
}>): Uint8Array {
    return sealTerminalProvisioningV3Payload({
        ...params,
        randomBytes: getRandomBytes,
    });
}

export function buildTerminalTokenOnlyResponseV3(params: Readonly<{
    terminalEphemeralPublicKey: Uint8Array;
    pairingSecret: Uint8Array;
    createdAtMs: number;
    expiresAtMs: number;
}>): Uint8Array {
    return sealTerminalProvisioningV3TokenOnlyPayload({
        ...params,
        randomBytes: getRandomBytes,
    });
}
