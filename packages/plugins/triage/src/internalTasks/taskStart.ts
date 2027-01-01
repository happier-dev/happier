import type { PluginCancellationOptions } from '@happier-dev/plugin-sdk';
import type { TodoReadinessV1 } from '@happier-dev/plugin-sdk/protocol';
import { TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1 } from '@happier-dev/triage-protocol/v1';

import { TriageReadActionsResultV1Schema } from '../actions/actionsCatalogProtocol.js';
import { resolveTriageActionInstructionV1, resolveTriageActionReferencesV1, type TriageActionResolutionHostV1 } from '../sessions/actionResolution.js';
import { planTriageOfferableActionsV1, planTriageOfferedActionsV1, readTriageActionIntentV1, type TriageActionV1 } from '../settings/actions.js';
import { INTERNAL_TASK_DESCRIPTOR_V1 } from './contribution.js';

const TASK_SUBJECTS = INTERNAL_TASK_DESCRIPTOR_V1.kinds.filter(kind => kind.task).map(kind => kind.workflowSubject);

/** The Task readiness reasons that stop a fresh launch, before it creates a Session. */
export function readInternalTaskStartBlockV1(readiness: TodoReadinessV1 | undefined): 'task_not_ready' | 'on_hold' | undefined {
    if (readiness?.ready !== false) return undefined;
    if (readiness.reason === 'on_hold') return readiness.reason;
    if (readiness.reason === 'blocker_not_terminal' || readiness.reason === 'blocker_unreadable') return 'task_not_ready';
    return undefined;
}

/** The person's configured action that takes a Task and works on it. */
export function findInternalTaskStartActionV1(actions: readonly TriageActionV1[]): TriageActionV1 | undefined {
    return planTriageOfferableActionsV1(actions).find(action => readTriageActionIntentV1(action) === 'fix'
        && TASK_SUBJECTS.some(subject => planTriageOfferedActionsV1([action], subject).length > 0));
}

/** The first message that action sends. Null when its text can't be read, so nothing is started without one. */
export async function readInternalTaskStartTextV1(host: TriageActionResolutionHostV1, options: PluginCancellationOptions): Promise<string | null> {
    const read = TriageReadActionsResultV1Schema.parse(await host.executeAction(TRIAGE_READ_SESSION_HANDOFF_CHOICES_ACTION_REF_V1, { v: 1 }, options));
    const action = read.availability === 'unavailable' ? undefined : findInternalTaskStartActionV1(read.actions);
    if (action?.target.kind !== 'agent') return null;
    const references = await resolveTriageActionReferencesV1(host, { profileId: null, target: action.target }, options);
    return references.status === 'resolved' ? resolveTriageActionInstructionV1(action, references.prompt?.text ?? null) : null;
}
