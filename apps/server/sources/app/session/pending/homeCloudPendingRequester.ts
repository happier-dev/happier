import { ExternalActionRequestIdV1Schema } from '@happier-dev/protocol/actions/externalActionRequestId';
import { AuthTokenAuthenticationEvidenceV1Schema } from '@happier-dev/protocol/auth/authToken';
import { CallerInputConstraintsV1Schema } from '@happier-dev/protocol/auth/callerInputConstraintsV1';
import { SessionActionRpcOriginV1Schema } from '@happier-dev/protocol/rpc/socketWorkspaceSyncRoutingV1';
import { z } from 'zod/mini';

import type { HomeCloudRequester } from '../cloud/homeCloudRequester';

const StoredHomeCloudRequesterSchema = z.strictObject({
    kind: z.literal('home_cloud_requester_v1'),
    accountId: z.string(),
    requestId: ExternalActionRequestIdV1Schema,
    authentication: z.strictObject({
        authority: z.enum(['present_user', 'account_automation']),
        verifiedPresentAccountCredential: z.optional(z.literal(true)),
        authenticationEvidence: z.optional(z.array(AuthTokenAuthenticationEvidenceV1Schema)),
        tokenEpoch: z.optional(z.number()),
        contentDisclosureSessionId: z.optional(z.string()),
        callerInputConstraints: z.optional(CallerInputConstraintsV1Schema),
        externalActionExecutionAuthorized: z.optional(z.literal(true)),
    }),
    sessionActionOrigin: z.optional(SessionActionRpcOriginV1Schema),
});

export const homeCloudPendingRequester = Symbol('homeCloudPendingRequester');

/** Server-private custody in the existing Pending bootstrap slot. */
export function storeHomeCloudPendingRequester(requester: HomeCloudRequester): z.infer<typeof StoredHomeCloudRequesterSchema> {
    const { authentication } = requester;
    return {
        kind: 'home_cloud_requester_v1',
        accountId: requester.accountId,
        requestId: requester.requestId,
        authentication: {
            authority: authentication.authority,
            ...(authentication.verifiedPresentAccountCredential ? { verifiedPresentAccountCredential: true } : {}),
            ...(authentication.authenticationEvidence ? { authenticationEvidence: [...authentication.authenticationEvidence] } : {}),
            ...(authentication.tokenEpoch !== undefined ? { tokenEpoch: authentication.tokenEpoch } : {}),
            ...(authentication.contentDisclosureSessionId ? { contentDisclosureSessionId: authentication.contentDisclosureSessionId } : {}),
            ...(authentication.callerInputConstraints ? { callerInputConstraints: authentication.callerInputConstraints } : {}),
            ...(authentication.externalActionExecutionAuthorized ? { externalActionExecutionAuthorized: true } : {}),
        },
        ...(requester.sessionActionOrigin ? { sessionActionOrigin: requester.sessionActionOrigin } : {}),
    };
}

export function readHomeCloudPendingRequester(value: unknown): HomeCloudRequester | undefined {
    const parsed = StoredHomeCloudRequesterSchema.safeParse(value);
    if (!parsed.success) return undefined;
    const { accountId, requestId, authentication, sessionActionOrigin } = parsed.data;
    return {
        accountId,
        requestId,
        authentication: { ...authentication, authenticationEvidence: authentication.authenticationEvidence, env: process.env },
        ...(sessionActionOrigin ? { sessionActionOrigin } : {}),
    };
}
