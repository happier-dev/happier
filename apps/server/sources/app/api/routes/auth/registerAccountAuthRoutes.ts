import { z } from "zod";
import * as privacyKit from "privacy-kit";
import { db } from "@/storage/db";
import { approveWhileSignedIn } from "@/app/auth/signIn/approveWhileSignedIn";
import { issueApprovedSignInToken } from "@/app/auth/signIn/signIn";
import { type Fastify } from "../../types";
import { resolveAccountAuthRequestPolicyFromEnv } from "./accountAuthRequestPolicy";

export function registerAccountAuthRoutes(app: Fastify): void {
    const requestedSchema = z.object({ state: z.literal('requested') });
    const invalidKeySchema = z.object({ error: z.literal('Invalid public key') });
    const authorizedV1Schema = z.object({
        state: z.literal('authorized'),
        token: z.string(),
        response: z.string(),
    });
    const authorizedV2Schema = z.object({
        state: z.literal('authorized'),
        tokenEncrypted: z.string(),
        response: z.string(),
    });

    const buildCommonHandler = (version: 'v1' | 'v2') => {
        return async (request: any, reply: any) => {
            const tweetnacl = (await import("tweetnacl")).default;
            if (String(request.body.publicKey).length > 512) {
                return reply.code(401).send({ error: 'Invalid public key' });
            }
            let publicKey: ReturnType<typeof privacyKit.decodeBase64>;
            try {
                publicKey = privacyKit.decodeBase64(request.body.publicKey);
            } catch {
                return reply.code(401).send({ error: 'Invalid public key' });
            }
            const isValid = tweetnacl.box.publicKeyLength === publicKey.length;
            if (!isValid) {
                return reply.code(401).send({ error: 'Invalid public key' });
            }

            const policy = resolveAccountAuthRequestPolicyFromEnv(process.env);
            const isExpired = (createdAt: Date): boolean => {
                const ageMs = Date.now() - createdAt.getTime();
                return ageMs > policy.ttlMs;
            };

            const publicKeyHex = privacyKit.encodeHex(publicKey);
            const existing = await db.accountAuthRequest.findUnique({
                where: { publicKey: publicKeyHex },
            });
            if (existing && isExpired(existing.createdAt)) {
                // Best-effort cleanup: expired requests should not linger indefinitely.
                await db.accountAuthRequest.delete({ where: { id: existing.id } }).catch(() => { });
            }

            const answer = await db.accountAuthRequest.upsert({
                where: { publicKey: publicKeyHex },
                update: {},
                create: { publicKey: publicKeyHex }
            });

            // Expiry also applies after response to avoid indefinite "wait arbitrarily long then fetch token" behavior.
            if (isExpired(answer.createdAt)) {
                await db.accountAuthRequest.delete({ where: { id: answer.id } }).catch(() => { });
                return reply.send({ state: 'requested' });
            }

            if (answer.response && answer.responseAccountId) {
                const token = await issueApprovedSignInToken({
                    accountId: answer.responseAccountId,
                    terminalSignInId: null,
                    isStillApproved: async () => await db.accountAuthRequest.findUnique({
                        where: { id: answer.id },
                        select: { id: true },
                    }) !== null,
                });
                if (!token) return reply.send({ state: 'requested' });
                if (version === 'v1') {
                    return reply.send({
                        state: 'authorized',
                        token,
                        response: answer.response,
                    });
                }

                const ephemeralKeyPair = tweetnacl.box.keyPair();
                const nonce = tweetnacl.randomBytes(tweetnacl.box.nonceLength);
                const encrypted = tweetnacl.box(new TextEncoder().encode(token), nonce, publicKey, ephemeralKeyPair.secretKey);

                // Bundle format: ephemeral public key (32 bytes) + nonce (24 bytes) + encrypted token
                const tokenEncryptedBundle = new Uint8Array(ephemeralKeyPair.publicKey.length + nonce.length + encrypted.length);
                tokenEncryptedBundle.set(ephemeralKeyPair.publicKey, 0);
                tokenEncryptedBundle.set(nonce, ephemeralKeyPair.publicKey.length);
                tokenEncryptedBundle.set(encrypted, ephemeralKeyPair.publicKey.length + nonce.length);

                return reply.send({
                    state: 'authorized',
                    tokenEncrypted: privacyKit.encodeBase64(tokenEncryptedBundle),
                    response: answer.response,
                });
            }

            return reply.send({ state: 'requested' });
        };
    };

    // Account auth request
    app.post('/v1/auth/account/request', {
        schema: {
            body: z.object({
                publicKey: z.string(),
            }),
            response: {
                200: z.union([requestedSchema, authorizedV1Schema]),
                401: invalidKeySchema,
            }
        }
    }, buildCommonHandler('v1'));

    // Account auth request (v2) - returns encrypted token and no plaintext token
    app.post('/v2/auth/account/request', {
        schema: {
            body: z.object({
                publicKey: z.string(),
            }),
            response: {
                200: z.union([requestedSchema, authorizedV2Schema]),
                401: invalidKeySchema,
            }
        }
    }, buildCommonHandler('v2'));

    // Approve account auth request
    app.post('/v1/auth/account/response', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                response: z.string(),
                publicKey: z.string()
            })
        }
    }, async (request, reply) => {
        // A linked device gets a sign-in with no pairing to end, so a computer could use it to outlive its removal.
        if (request.signIn.terminalSignInId) {
            return reply.code(403).send({ error: 'computer_sign_in_not_allowed' });
        }
        const tweetnacl = (await import("tweetnacl")).default;
        if (String(request.body.publicKey).length > 512) {
            return reply.code(401).send({ error: 'Invalid public key' });
        }
        let publicKey: ReturnType<typeof privacyKit.decodeBase64>;
        try {
            publicKey = privacyKit.decodeBase64(request.body.publicKey);
        } catch {
            return reply.code(401).send({ error: 'Invalid public key' });
        }
        const isValid = tweetnacl.box.publicKeyLength === publicKey.length;
        if (!isValid) {
            return reply.code(401).send({ error: 'Invalid public key' });
        }
        const authRequest = await db.accountAuthRequest.findUnique({
            where: { publicKey: privacyKit.encodeHex(publicKey) }
        });
        if (!authRequest) {
            return reply.code(404).send({ error: 'Request not found' });
        }

        const policy = resolveAccountAuthRequestPolicyFromEnv(process.env);
        const ageMs = Date.now() - authRequest.createdAt.getTime();
        if (ageMs > policy.ttlMs) {
            await db.accountAuthRequest.delete({ where: { id: authRequest.id } }).catch(() => { });
            return reply.code(404).send({ error: 'Request not found' });
        }

        if (!authRequest.response) {
            const approval = await approveWhileSignedIn(request.signIn, async (tx) => {
                await tx.accountAuthRequest.updateMany({
                    where: { id: authRequest.id, response: null },
                    data: { response: request.body.response, responseAccountId: request.userId },
                });
                return true;
            });
            if (approval !== "approved") return reply.code(401).send({ error: 'Invalid token', code: 'invalid-token' });
        }
        return reply.send({ success: true });
    });
}
