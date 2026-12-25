import { z } from "../zodRuntimePolicy.js";

export const TerminalAuthRequestStatusSchema = z.object({
    status: z.enum(['not_found', 'pending', 'authorized']),
    supportsV2: z.boolean(),
    /** With `not_found`: a person declined this request, so it ended before it expired. */
    declined: z.optional(z.literal(true)),
    /** Installation facts from the pairing transcript, relayed unverified by the Home. */
    installationBindingCandidate: z.optional(z.unknown()),
});

export type TerminalAuthRequestStatus = z.infer<typeof TerminalAuthRequestStatusSchema>;

/** Receipt for POST /v1/auth/response. Team policies qualify the credential at use. */
export const TerminalApprovalSuccessSchema = z.object({
    success: z.literal(true),
    unattendedTeamAccess: z.optional(z.literal("authentication_evidence_unavailable")),
    /** Present when the Home stored the approver's signed Machine installation binding. */
    installationBinding: z.optional(z.literal("stored")),
    /** Registration ID selected by the Home's stored installation binding. */
    machineId: z.optional(z.string()),
});

export type TerminalApprovalSuccess = z.infer<typeof TerminalApprovalSuccessSchema>;
