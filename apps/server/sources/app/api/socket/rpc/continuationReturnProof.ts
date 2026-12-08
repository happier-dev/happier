import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { SocketRpcContinuationReturnV1 } from "@happier-dev/protocol/socketRpc";
import { createServerAuthPurposeKeyReader, readLegacyServerMasterSecret } from "@/modules/serverKeyring";

const CONTINUATION_RETURN_PROOF_DOMAIN = "happier.socketRpc.continuationReturn.v1";
const readPurposeKeys = createServerAuthPurposeKeyReader(CONTINUATION_RETURN_PROOF_DOMAIN);

let ephemeralFallbackKey: Buffer | null = null;

function resolveLegacyContinuationReturnHmacKey(): Buffer | string {
    const masterSecret = readLegacyServerMasterSecret(process.env);
    if (masterSecret) return masterSecret;
    if (!ephemeralFallbackKey) {
        ephemeralFallbackKey = randomBytes(32);
    }
    return ephemeralFallbackKey;
}

function continuationReturnProofPayload(params: Readonly<{
    targetSocketId: string;
    targetRequestId: string;
    callerSocketId: string;
    callerRequestId: string;
}>): string {
    return JSON.stringify([
        CONTINUATION_RETURN_PROOF_DOMAIN,
        params.targetSocketId,
        params.targetRequestId,
        params.callerSocketId,
        params.callerRequestId,
    ]);
}

function computeContinuationReturnProof(payload: string, key: Buffer | string): string {
    return createHmac("sha256", key)
        .update(payload, "utf8")
        .digest("base64url");
}

export function signSocketRpcContinuationReturn(params: Readonly<{
    returnTo: SocketRpcContinuationReturnV1;
    targetSocketId: string;
    targetRequestId: string;
}>): SocketRpcContinuationReturnV1 {
    return {
        socketId: params.returnTo.socketId,
        requestId: params.returnTo.requestId,
        proof: computeContinuationReturnProof(continuationReturnProofPayload({
            targetSocketId: params.targetSocketId,
            targetRequestId: params.targetRequestId,
            callerSocketId: params.returnTo.socketId,
            callerRequestId: params.returnTo.requestId,
        }), readPurposeKeys()?.active ?? resolveLegacyContinuationReturnHmacKey()),
    };
}

export function verifySocketRpcContinuationReturn(params: Readonly<{
    returnTo: SocketRpcContinuationReturnV1;
    targetSocketId: string;
    targetRequestId: string;
}>): boolean {
    if (typeof params.returnTo.proof !== "string" || params.returnTo.proof.length === 0) {
        return false;
    }
    const payload = continuationReturnProofPayload({
        targetSocketId: params.targetSocketId,
        targetRequestId: params.targetRequestId,
        callerSocketId: params.returnTo.socketId,
        callerRequestId: params.returnTo.requestId,
    });
    const actualBuf = Buffer.from(params.returnTo.proof, "utf8");
    const matches = (key: Buffer | string) => {
        const expected = Buffer.from(computeContinuationReturnProof(payload, key), "utf8");
        return expected.length === actualBuf.length && timingSafeEqual(expected, actualBuf);
    };
    const keys = readPurposeKeys();
    return (keys !== undefined && (matches(keys.active) || keys.previous.some(matches)))
        || matches(resolveLegacyContinuationReturnHmacKey());
}
