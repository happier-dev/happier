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
import { createExecutionRunLauncherDetailsTab, resolveExecutionRunLauncherIntentForAction } from './executionRunLauncherModel';

export type ExecutionRunLauncherDraftSeed = Readonly<{ scope: ServerAccountScope }> & (
    /** `input` prefills the form. A seed without instructions keeps the person's draft text. */
    | Readonly<{ sessionId: string; actionId: ActionId; input?: Record<string, unknown>; appendInstructions?: true }>
    | Readonly<{ sessionId: null; actionId: 'review.start'; input: Record<string, unknown>;
        workspace?: Readonly<{ machineId: string; cwd: string; workspaceId?: string }> }>
);

/** The Review start sheet with no Session: what every global "Start a review" entry opens. */
export function detachedReviewStartSeed(scope: ServerAccountScope): ExecutionRunLauncherDraftSeed {
    return { scope, sessionId: null, actionId: 'review.start', input: buildExecutionRunActionDraftInputForUi({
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
    let text = instructions;
    if (instructions.trim() && seed.appendInstructions) {
        const document = getSessionDraftSnapshot(seed.scope, { kind: 'session', sessionId: seed.sessionId })?.document;
        const existing = getSessionDraftDocumentField(document ?? null, executionRunLauncherDraftFieldPath(key, 'text'))?.value;
        if (typeof existing === 'string' && existing.trim() && existing !== instructions) {
            text = `${existing}\n\n${instructions}`;
        }
    }
    writeExistingSessionDraft({ scope: seed.scope, sessionId: seed.sessionId, patch: {
        executionRunLauncher: { key, patch: {
            ...(text.trim() ? { text } : {}),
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
