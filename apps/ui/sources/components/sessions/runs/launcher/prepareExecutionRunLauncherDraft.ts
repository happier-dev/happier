import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { ReviewDocumentSubjectV1 } from '@happier-dev/protocol/reviews/reviewStart';
import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { randomUUID } from '@/platform/randomUUID';
import { executionRunLauncherDraftFieldPath, getSessionDraftSnapshot, writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { getSessionDraftDocumentField } from '@/sync/ops/sessionDrafts/sessionDraftDocumentFields';
import { executionRunLauncherDraftKey } from '@/components/sessions/agents/launch/agentStartDrafts';
import { findRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { readKnownRoleCatalogEntry } from '@/components/roles/catalog/useRoleCatalog';
import { buildExecutionRunActionDraftInputForUi } from '@/sync/domains/actions/buildExecutionRunActionDraftInputForUi';
import { askFirstReviewStep, isReviewTryItStep, type ReviewDraftStep } from '@/components/reviews/start/reviewTryItDraft';
import type { ComparisonReviewDraftInput } from './useComparisonReviewDraft';
import { createExecutionRunLauncherDetailsTab, resolveExecutionRunLauncherIntentForAction } from './executionRunLauncherModel';

export type ExecutionRunLauncherDraftSeed = Readonly<{ scope: ServerAccountScope }> & (
    /** `input` prefills the form. A seed without instructions keeps the person's draft text. */
    | Readonly<{ sessionId: string; actionId: ActionId; input?: Record<string, unknown> }>
    | Readonly<{ sessionId: null; actionId: 'review.start'; input: Record<string, unknown>;
        workspace?: Readonly<{ machineId: string; cwd: string; workspaceId?: string }>;
        /** The comparison chosen where this starts: it is what the start reads, so its Changes aren't asked. */
        comparisonReview?: ComparisonReviewDraftInput }>
);

/** The Review start sheet with no Session: what every global "Start a review" entry opens. */
export function detachedReviewStartSeed(scope: ServerAccountScope, workspace?: Readonly<{ machineId: string; cwd: string }>): ExecutionRunLauncherDraftSeed {
    return { scope, sessionId: null, actionId: 'review.start', ...(workspace ? { workspace } : {}), input: buildExecutionRunActionDraftInputForUi({
        actionId: 'review.start', sessionId: null, instructions: '', extra: { target: { kind: 'detached' } } }) };
}

/** The same start for one saved version of a Document: its readers read only that, so nothing about code is asked. */
export function detachedDocumentReviewStartSeed(scope: ServerAccountScope, subject: ReviewDocumentSubjectV1, owningTask?: TaskResourceAddressV1): ExecutionRunLauncherDraftSeed {
    return { scope, sessionId: null, actionId: 'review.start', input: buildExecutionRunActionDraftInputForUi({
        actionId: 'review.start', sessionId: null, instructions: '', extra: { target: { kind: 'detached' }, subject, ...(owningTask ? { owningTask } : {}), scope: 'document',
            changeType: 'uncommitted', base: { kind: 'none' }, outputs: [] } }) };
}

export function prepareExecutionRunLauncherDraft(seed: ExecutionRunLauncherDraftSeed & Readonly<{ sessionId: string }>) {
    const intent = resolveExecutionRunLauncherIntentForAction(seed.actionId) ?? 'review';
    if (!seed.input) return createExecutionRunLauncherDetailsTab(intent);
    const roleId = typeof seed.input.roleId === 'string' ? seed.input.roleId : null;
    const instructions = typeof seed.input.instructions === 'string' ? seed.input.instructions : '';
    const key = executionRunLauncherDraftKey({ intent, roleId });
    writeExistingSessionDraft({ scope: seed.scope, sessionId: seed.sessionId, patch: {
        executionRunLauncher: { key, patch: {
            ...(instructions.trim() ? { text: instructions } : {}),
            selection: StrictJsonValueSchema.parse({
                identity: { correlationId: randomUUID(), inputLocalId: randomUUID() },
                actionInput: seed.input,
            }),
        } },
    } });
    // A role names its tab once its name is known; until the Account catalog has read it, the tab says what it starts.
    return createExecutionRunLauncherDetailsTab(intent, roleId ? {
        roleId, title: findRoleDisplayName(roleId, undefined, readKnownRoleCatalogEntry(seed.scope, roleId))
            ?? createExecutionRunLauncherDetailsTab(intent).title,
    } : undefined);
}

function record(value: unknown): Readonly<Record<string, unknown>> | null {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Readonly<Record<string, unknown>> : null;
}

/**
 * The Session's Run QA sheet keeps one draft beside its ordinary Review draft. What a person filled in there
 * stays; new words join its "What to check", and a named app replaces the one it had.
 */
export function prepareSessionRunQaDraft(seed: ExecutionRunLauncherDraftSeed & Readonly<{ sessionId: string; input: Record<string, unknown> }>): void {
    const key = executionRunLauncherDraftKey({ intent: 'review', runQa: true });
    const words = typeof seed.input.instructions === 'string' ? seed.input.instructions.trim() : '';
    const seeded = seed.input.steps as readonly ReviewDraftStep[];
    const document = getSessionDraftSnapshot(seed.scope, { kind: 'session', sessionId: seed.sessionId })?.document;
    const kept = record(record(getSessionDraftDocumentField(document ?? null,
        executionRunLauncherDraftFieldPath(key, 'selection'))?.value)?.actionInput);
    const keptSteps = Array.isArray(kept?.steps) ? kept.steps as readonly ReviewDraftStep[] : [];
    const app = seeded.find(isReviewTryItStep)?.tryIt.app;
    const tryIndex = keptSteps.findIndex(isReviewTryItStep);
    if (tryIndex >= 0 && !words && !app) return;
    const actionInput = tryIndex < 0 ? { ...seed.input, instructions: '', steps: askFirstReviewStep(seeded, words) }
        : { ...kept, steps: keptSteps.map((step, index) => {
            if (index !== tryIndex || !isReviewTryItStep(step)) return step;
            const asked = step.instructions?.trim() ?? '';
            return { ...step,
                instructions: words && words !== asked ? [asked, words].filter(Boolean).join('\n\n') : asked,
                tryIt: { ...step.tryIt, ...(app ? { app } : {}) } };
        }) };
    writeExistingSessionDraft({ scope: seed.scope, sessionId: seed.sessionId, patch: {
        executionRunLauncher: { key, patch: { selection: StrictJsonValueSchema.parse({
            identity: { correlationId: randomUUID(), inputLocalId: randomUUID() }, actionInput }) } },
    } });
}
