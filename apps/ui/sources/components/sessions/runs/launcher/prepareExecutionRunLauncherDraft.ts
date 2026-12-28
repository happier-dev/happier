import type { ActionId } from '@happier-dev/protocol/actions/actionIds';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { StrictJsonValueSchema } from '@happier-dev/protocol/json/strictJsonValue';
import { randomUUID } from '@/platform/randomUUID';
import { writeExistingSessionDraft } from '@/sync/ops/sessionDrafts/sessionDraftRepository';
import { executionRunLauncherDraftKey } from '@/components/sessions/agents/launch/agentStartDrafts';
import { findRoleDisplayName } from '@/sync/domains/roles/roleCatalog';
import { readKnownRoleCatalogEntry } from '@/components/roles/catalog/useRoleCatalog';
import { buildExecutionRunActionDraftInputForUi } from '@/sync/domains/actions/buildExecutionRunActionDraftInputForUi';
import { createExecutionRunLauncherDetailsTab, type ExecutionRunIntent } from './executionRunLauncherModel';

export type ExecutionRunLauncherDraftSeed = Readonly<{ scope: ServerAccountScope }> & (
    /** `input` prefills the form and replaces its unsent draft. Without it the form opens as the person left it. */
    | Readonly<{ sessionId: string; actionId: ActionId; input?: Record<string, unknown> }>
    | Readonly<{ sessionId: null; actionId: 'review.start'; input: Record<string, unknown> }>
);

/** The Review start sheet with no Session: what every global "Start a review" entry opens. */
export function detachedReviewStartSeed(scope: ServerAccountScope): ExecutionRunLauncherDraftSeed {
    return { scope, sessionId: null, actionId: 'review.start', input: buildExecutionRunActionDraftInputForUi({
        actionId: 'review.start', sessionId: null, instructions: '', extra: { target: { kind: 'detached' } } }) };
}

export function prepareExecutionRunLauncherDraft(seed: ExecutionRunLauncherDraftSeed & Readonly<{ sessionId: string }>) {
    const intent: ExecutionRunIntent = seed.actionId === 'subagents.plan.start' ? 'plan'
        : seed.actionId === 'subagents.delegate.start' ? 'delegate' : 'review';
    if (!seed.input) return createExecutionRunLauncherDetailsTab(intent);
    const roleId = typeof seed.input.roleId === 'string' ? seed.input.roleId : null;
    writeExistingSessionDraft({ scope: seed.scope, sessionId: seed.sessionId, patch: {
        executionRunLauncher: { key: executionRunLauncherDraftKey({ intent, roleId }), patch: {
            text: typeof seed.input.instructions === 'string' ? seed.input.instructions : '',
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
