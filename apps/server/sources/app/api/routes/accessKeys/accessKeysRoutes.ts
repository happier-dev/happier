import { Fastify } from "../../types";
import { z } from "zod/mini";
import { log } from "@/utils/logging/log";
import { inReadSnapshot, inTx } from "@/storage/inTx";
import { SessionMachineAccessKeyParamsSchema, SessionMachineAccessKeyCreateBodySchema, SessionMachineEnvelopeBodySchema } from '@/app/accessKeys/sessionMachineAccessKeyRequest';
import { decodeEncryptedDataKeyEnvelopeV1Base64 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import {
    createSessionMachineAccessKeyInTx,
    readSessionMachineAccessKeyInTx,
    readSessionMachineBindingAdmissionInTx,
    setSessionMachineEnvelopeInTx,
    updateSessionMachineAccessKeyDataInTx,
} from "@/app/accessKeys/sessionMachineAccessKeyMutations";

export function accessKeysRoutes(app: Fastify) {
    // Get Access Key API
    app.get('/v1/access-keys/:sessionId/:machineId', {
        preHandler: app.authenticate,
        schema: {
            params: SessionMachineAccessKeyParamsSchema,
            response: {
                200: z.object({
                    accessKey: z.nullable(z.union([
                        z.strictObject({ data: z.string(), dataVersion: z.number(),
                            machineEnvelope: z.nullable(z.string()), createdAt: z.number(), updatedAt: z.number() }),
                        z.strictObject({ machineEnvelope: z.nullable(z.string()) }),
                    ]))
                }),
                404: z.object({
                    error: z.literal('Session or machine not found')
                }),
                500: z.object({
                    error: z.literal('Failed to get access key')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId, machineId } = request.params;
        const binding = { accountId: userId, machineId, sessionId };
        const restricted = request.restrictedMachineSessionAdmission;

        try {
            const resolved = await inReadSnapshot(async tx => {
                const admission = await readSessionMachineBindingAdmissionInTx(tx, binding);
                if (admission.state !== "available" || restricted?.kind === "envelope"
                    && (admission.receipt?.installationId !== restricted.installationId
                        || admission.receipt?.custodianAccountId !== restricted.custodianAccountId)) {
                    return { available: false as const, accessKey: null };
                }
                return { available: true as const, accessKey: await readSessionMachineAccessKeyInTx(tx, binding) };
            });
            if (!resolved.available) {
                return reply.code(404).send({ error: 'Session or machine not found' });
            }
            const { accessKey } = resolved;

            if (!accessKey) {
                return reply.send({ accessKey: null });
            }

            const machineEnvelope = accessKey.machineEnvelope ? encodeBase64(accessKey.machineEnvelope) : null;
            if (restricted?.kind === "envelope") return reply.send({ accessKey: { machineEnvelope } });
            return reply.send({
                accessKey: {
                    data: accessKey.data,
                    dataVersion: accessKey.dataVersion,
                    machineEnvelope,
                    createdAt: accessKey.createdAt.getTime(),
                    updatedAt: accessKey.updatedAt.getTime()
                }
            });
        } catch (error) {
            log({ module: 'api', level: 'error', error }, 'Failed to get access key');
            return reply.code(500).send({ error: 'Failed to get access key' });
        }
    });

    // Create Access Key API
    app.post('/v1/access-keys/:sessionId/:machineId', {
        preHandler: app.authenticate,
        schema: {
            params: SessionMachineAccessKeyParamsSchema,
            body: SessionMachineAccessKeyCreateBodySchema,
            response: {
                200: z.object({
                    success: z.boolean(),
                    accessKey: z.optional(z.object({
                        data: z.string(),
                        dataVersion: z.number(),
                        createdAt: z.number(),
                        updatedAt: z.number()
                    })),
                    error: z.optional(z.string())
                }),
                404: z.object({
                    error: z.literal('Session or machine not found')
                }),
                400: z.object({
                    error: z.literal('invalid-machine-envelope')
                }),
                409: z.object({
                    error: z.enum(['Access key already exists', 'machine-recipient-unavailable'])
                }),
                500: z.object({
                    error: z.literal('Failed to create access key')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId, machineId } = request.params;
        const { data } = request.body;
        const machineEnvelope = request.body.machineEnvelope === undefined
            ? undefined : decodeEncryptedDataKeyEnvelopeV1Base64(request.body.machineEnvelope);
        if (machineEnvelope === null) return reply.code(400).send({ error: 'invalid-machine-envelope' });

        try {
            const created = await inTx(tx => createSessionMachineAccessKeyInTx(tx, {
                accountId: userId, machineId, sessionId, data, ...(machineEnvelope ? { machineEnvelope } : {}),
            }));

            if (!created.ok) {
                if (created.reason === "binding-not-found") return reply.code(404).send({ error: 'Session or machine not found' });
                return reply.code(409).send({
                    error: created.reason === "machine-recipient-unavailable" ? 'machine-recipient-unavailable' : 'Access key already exists',
                });
            }

            if (created.created) {
                log({ module: 'access-keys', userId, sessionId, machineId }, 'Created new access key');
            }

            return reply.send({
                success: true,
                accessKey: {
                    data: created.accessKey.data,
                    dataVersion: created.accessKey.dataVersion,
                    createdAt: created.accessKey.createdAt.getTime(),
                    updatedAt: created.accessKey.updatedAt.getTime()
                }
            });
        } catch (error) {
            log({ module: 'api', level: 'error', error }, 'Failed to create access key');
            return reply.code(500).send({ error: 'Failed to create access key' });
        }
    });

    // Deliver the Session key to the Machine's own installation (set once per installation)
    app.put('/v1/access-keys/:sessionId/:machineId/machine-envelope', {
        preHandler: app.authenticate,
        schema: {
            params: SessionMachineAccessKeyParamsSchema,
            body: SessionMachineEnvelopeBodySchema,
            response: {
                200: z.object({ success: z.literal(true) }),
                400: z.object({ error: z.literal('invalid-machine-envelope') }),
                404: z.object({ error: z.literal('Access key not found') }),
                409: z.object({ error: z.enum(['machine-envelope-already-set', 'machine-recipient-unavailable']) }),
            },
        },
    }, async (request, reply) => {
        const { sessionId, machineId } = request.params;
        const machineEnvelope = decodeEncryptedDataKeyEnvelopeV1Base64(request.body.machineEnvelope);
        if (!machineEnvelope) return reply.code(400).send({ error: 'invalid-machine-envelope' });
        const set = await inTx(tx => setSessionMachineEnvelopeInTx(tx, {
            accountId: request.userId, machineId, sessionId, machineEnvelope,
        }));
        if (set.ok) return reply.send({ success: true });
        if (set.reason === 'not-found') return reply.code(404).send({ error: 'Access key not found' });
        return reply.code(409).send({ error: set.reason === 'already-set' ? 'machine-envelope-already-set' : 'machine-recipient-unavailable' });
    });

    // Update Access Key API
    app.put('/v1/access-keys/:sessionId/:machineId', {
        preHandler: app.authenticate,
        schema: {
            params: SessionMachineAccessKeyParamsSchema,
            body: z.object({
                data: z.string(),
                expectedVersion: z.number().check(z.int(), z.minimum(0))
            }),
            response: {
                200: z.union([
                    z.object({
                        success: z.literal(true),
                        version: z.number()
                    }),
                    z.object({
                        success: z.literal(false),
                        error: z.literal('version-mismatch'),
                        currentVersion: z.number(),
                        currentData: z.string()
                    })
                ]),
                404: z.object({
                    error: z.literal('Access key not found')
                }),
                500: z.object({
                    success: z.literal(false),
                    error: z.literal('Failed to update access key')
                })
            }
        }
    }, async (request, reply) => {
        const userId = request.userId;
        const { sessionId, machineId } = request.params;
        const { data, expectedVersion } = request.body;

        try {
            const updated = await inTx(tx => updateSessionMachineAccessKeyDataInTx(tx, {
                accountId: userId,
                machineId,
                sessionId,
                data,
                expectedVersion,
            }));

            if (!updated.ok) {
                if (updated.reason === "not-found") {
                    return reply.code(404).send({ error: 'Access key not found' });
                }
                return reply.code(200).send({
                    success: false,
                    error: 'version-mismatch',
                    currentVersion: updated.currentVersion,
                    currentData: updated.currentData
                });
            }

            log({ module: 'access-keys', userId, sessionId, machineId }, `Updated access key to version ${updated.version}`);

            return reply.send({
                success: true,
                version: updated.version
            });
        } catch (error) {
            log({ module: 'api', level: 'error', error }, 'Failed to update access key');
            return reply.code(500).send({
                success: false,
                error: 'Failed to update access key'
            });
        }
    });
}
