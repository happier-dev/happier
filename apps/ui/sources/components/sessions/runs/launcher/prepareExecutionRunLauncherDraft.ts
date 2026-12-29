import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { randomUUID } from '@/platform/randomUUID';
import { writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { executionRunLauncherDraftKey } from '@/components/sessions/agents/launch/agentStartDrafts';
import { findRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { readKnownRoleCatalogEntry } from '@/components/roles/catalog/useRoleCatalog';
import { buildExecutionRunActionDraftInputForUi } from '@/sync/domains/actions/buildExecutionRunActionDraftInputForUi';
import { createExecutionRunLauncherDetailsTab, resolveExecutionRunLauncherIntentForAction } from './executionRunLauncherModel';

export type ExecutionRunLauncherDraftSeed = Readonly<{ scope: ServerAccountScope }> & (
    /** `input` prefills the form. A seed without instructions keeps the person's draft text. */
    | Readonly<{ sessionId: string; actionId: ActionId; input?: Record<string, unknown> }>
    | Readonly<{ sessionId: null; actionId: 'review.start'; input: Record<string, unknown> }>
);

/** The Review start sheet with no Session: what every global "Start a review" entry opens. */
export function detachedReviewStartSeed(scope: ServerAccountScope): ExecutionRunLauncherDraftSeed {
    return { scope, sessionId: null, actionId: 'review.start', input: buildExecutionRunActionDraftInputForUi({
        actionId: 'review.start', sessionId: null, instructions: '', extra: { target: { kind: 'detached' } } }) };
}

export function prepareExecutionRunLauncherDraft(seed: ExecutionRunLauncherDraftSeed & Readonly<{ sessionId: string }>) {
    const intent = resolveExecutionRunLauncherIntentForAction(seed.actionId) ?? 'review';
    if (!seed.input) return createExecutionRunLauncherDetailsTab(intent);
    const roleId = typeof seed.input.roleId === 'string' ? seed.input.roleId : null;
    const instructions = typeof seed.input.instructions === 'string' ? seed.input.instructions : '';
    writeExistingSessionDraft({ scope: seed.scope, sessionId: seed.sessionId, patch: {
        executionRunLauncher: { key: executionRunLauncherDraftKey({ intent, roleId }), patch: {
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
