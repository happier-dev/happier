import { isPrismaErrorCode } from "@/storage/prisma";
import { readPrismaUniqueConstraint } from "@/storage/prismaErrors";
import { discussionFailure, type DiscussionFailureCode, type DiscussionResult } from './serviceTypes';

/** A declined initial invitation must unwind the entire create transaction before returning its refusal. */
export class DiscussionCreationRejectedError extends Error {
    constructor(readonly code: DiscussionFailureCode) {
        super(code);
        this.name = 'DiscussionCreationRejectedError';
    }
}

/** The retry identity and the id that follows from it. MySQL names every primary key `PRIMARY`. */
const DISCUSSION_CREATION_IDENTITY_CONSTRAINTS = ["Discussion_createdByAccountId_creationLocalId_key", "Discussion_pkey", "PRIMARY"];

/**
 * Identifies only the database identities used to adjudicate Discussion-create
 * replay. Other unique failures are defects and must remain visible rather than
 * being reinterpreted as idempotency races.
 */
export function isDiscussionCreationIdentityConflict(error: unknown): boolean {
    if (!isPrismaErrorCode(error, "P2002")) return false;
    const constraint = readPrismaUniqueConstraint(error);
    if (constraint === null) return false;
    if (constraint.modelName !== undefined && constraint.modelName !== "Discussion") return false;
    if (constraint.index !== undefined) return DISCUSSION_CREATION_IDENTITY_CONSTRAINTS.includes(constraint.index);
    const fields = constraint.fields ?? [];
    return fields.length === 1 && fields[0] === "id" || fields.length === 2 && fields.includes("createdByAccountId") && fields.includes("creationLocalId");
}

/**
 * A concurrent insert can invalidate the create transaction's initial identity
 * lookup. Restart the complete domain transaction once so its existing-row
 * actor/equality checks adjudicate the winner from committed state.
 */
export async function reconcileDiscussionCreationIdentityRace<T>(
    operation: () => Promise<T>,
): Promise<T | DiscussionResult<never>> {
    const attempt = async () => {
        try { return await operation(); }
        catch (error) {
            if (error instanceof DiscussionCreationRejectedError) return discussionFailure(error.code);
            throw error;
        }
    };
    try {
        return await attempt();
    } catch (error) {
        if (!isDiscussionCreationIdentityConflict(error)) throw error;
        return await attempt();
    }
}
