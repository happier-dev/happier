import type { SessionMetadataOwnerPatchV1 } from "@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1";

/** A runtime that writes its own Session without the owner's Account credentials. */
export type RestrictedSessionRuntimeKind = "ephemeral_session_runner" | "restricted_session";

/**
 * Owner-tuple fields a restricted Session process may carry: the Session-key
 * leaves (shared metadata, Agent state and its activity/timing facts) and the
 * owner leaves re-sent unchanged. A cancelled wait can transfer its Pending
 * hold to Home as an undated wait. Display, Team binding, model intent, publisher,
 * Project/workspace and bot-pause facts stay present-user writes.
 * The owner leaves are proved unchanged by the tuple writer's
 * `requireUnchangedOwnerLeaves` precondition. New owner-patch fields are refused
 * until they are added here.
 */
const RESTRICTED_SESSION_OWNER_PATCH_FIELDS = [
    "mode",
    "metadataLayoutVersion",
    "usageTimingV1",
    "usageLimitWaitV1",
    "displayProjectionV1",
    "activitySummaryV1",
    "expectedOwnerMetadata",
    "sharedMetadata",
    "ownerMetadata",
    "agentState",
] as const satisfies readonly (keyof SessionMetadataOwnerPatchV1)[];

/**
 * The one decision of which Session metadata patch a restricted runtime may
 * send. Its credential already binds the Session; this decides the content.
 *
 * - A restricted Runner credential is issued for its own Session's shared
 *   editor tuple, and may record the external identity of the conversation its
 *   Session hosts. Owner metadata modes remain present-user writes.
 * - A restricted Session process (another person's Session on this Machine)
 *   holds the Session key: it may write the owner tuple's Session-key leaves
 *   for that Session, including the cancelled Pending hold.
 */
export function isRestrictedRuntimeSessionPatchAllowed(runtime: RestrictedSessionRuntimeKind, body: object): boolean {
    if (runtime === "ephemeral_session_runner") {
        return ("mode" in body && body.mode === "shared_editor") || "externalIdentityTag" in body;
    }
    const allowed: readonly string[] = RESTRICTED_SESSION_OWNER_PATCH_FIELDS;
    const wait = "usageLimitWaitV1" in body ? body.usageLimitWaitV1 : undefined;
    return "mode" in body && body.mode === "owner"
        && (wait === undefined || (typeof wait === "object" && wait !== null
            && "status" in wait && wait.status === "armed" && "dueAtMs" in wait && wait.dueAtMs === null))
        && Object.entries(body).every(([field, value]) => value === undefined || allowed.includes(field));
}
