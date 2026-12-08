import { z } from 'zod/mini';

/** Ordinary requester-owned Session/Machine control-binding HTTP codec. */
export const SessionMachineAccessKeyParamsSchema = z.object({
    sessionId: z.string(),
    machineId: z.string(),
});

export const SessionMachineAccessKeyCreateBodySchema = z.object({
    data: z.string(),
    /** Base64 `machineInstallationDataKeyV1` Session envelope (OTHER), 0.3 only. */
    machineEnvelope: z.optional(z.string()),
});

export const SessionMachineEnvelopeBodySchema = z.strictObject({
    machineEnvelope: z.string(),
});
