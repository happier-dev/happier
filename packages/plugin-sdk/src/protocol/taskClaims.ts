import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { ResourceCallerAccessV1Schema, type ResourceCallerAccessV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
export { DiscussionAddressV1ProtocolSchema } from '@happier-dev/protocol/discussions';
export { stripMarkdown } from '@happier-dev/protocol/messages/markdownPlainText';
export { TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 } from '@happier-dev/protocol/todos/taskResourceV1';
import type { ProtocolComposableSchema } from './protocolFacade.js';

export const ResourceCallerAccessV1ProtocolSchema: ProtocolComposableSchema<ResourceCallerAccessV1> =
    projectZodProtocolSchema(ResourceCallerAccessV1Schema);

export {
    InternalTaskGraphPreviewV1ProtocolSchema,
    TodoAcceptanceActorV1ProtocolSchema,
    TodoAssigneeV1ProtocolSchema,
    TodoBeforeTakeV1ProtocolSchema,
    makeTodoGiveBackTakeKeyV1,
    TodoClaimAttemptBindingV1ProtocolSchema,
    TodoClaimMutationV1ProtocolSchema,
    TodoOutsideTakeFailureV1ProtocolSchema,
    TodoOutsideTaskAddressV1ProtocolSchema,
    type TodoOutsideTakeFailureV1,
    TodoReadinessV1ProtocolSchema,
    WorkerKeptArtifactAddressV1ProtocolSchema,
    canPickUpTodoV1,
    deriveTodoClaimReleaseV1,
    hasCompleteTodoMembershipV1,
    hasTodoEarlierWorkV1,
    readTodoClaimedSessionIdV1,
    selectTodoStatusSessionsV1,
    readTodoOutsideTakeWorkBlockV1,
    selectTodoOutsideTakeV1,
    type TodoClaimObservationV1,
    type TodoReadinessV1,
} from '@happier-dev/protocol/todos/todoSessionLinkV1';
export { readTodoReturnAcceptanceV1 } from '@happier-dev/protocol/todos/todoLinkedTaskV1';

import {
    InternalTaskBaseUnavailableV1Schema, InternalTaskStartAdmissionV1Schema, InternalTaskStartBaseV1Schema, InternalTaskStartChoiceV1Schema,
    type InternalTaskBaseUnavailableV1, type InternalTaskStartAdmissionV1, type InternalTaskStartBaseV1, type InternalTaskStartChoiceV1,
} from '@happier-dev/protocol/todos/todoStartV1';

import type { InternalTaskReadInputSchema, InternalTaskTransitionInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';

export type InternalTaskStartReadInputV1 = NonNullable<ReturnType<typeof InternalTaskReadInputSchema.parse>['start']>;
export type InternalTaskStartTransitionInputV1 = NonNullable<ReturnType<typeof InternalTaskTransitionInputSchema.parse>['start']>;

export const InternalTaskStartBaseV1ProtocolSchema: ProtocolComposableSchema<InternalTaskStartBaseV1> =
    projectZodProtocolSchema(InternalTaskStartBaseV1Schema);
export const InternalTaskStartChoiceV1ProtocolSchema: ProtocolComposableSchema<InternalTaskStartChoiceV1> =
    projectZodProtocolSchema(InternalTaskStartChoiceV1Schema);
export const InternalTaskBaseUnavailableV1ProtocolSchema: ProtocolComposableSchema<InternalTaskBaseUnavailableV1> =
    projectZodProtocolSchema(InternalTaskBaseUnavailableV1Schema);
export const InternalTaskStartAdmissionV1ProtocolSchema: ProtocolComposableSchema<InternalTaskStartAdmissionV1> =
    projectZodProtocolSchema(InternalTaskStartAdmissionV1Schema);
export {
    admitSelectedTaskStartsV1, internalTaskBaseUnavailableV1,
    type InternalTaskStartAdmissionV1, type InternalTaskStartChoiceV1, type InternalTaskBaseUnavailableV1,
} from '@happier-dev/protocol/actions/internalTaskActions';
export type { InternalTaskStartBaseV1 } from '@happier-dev/protocol/todos/todoStartV1';
import { InternalTaskPlanCreateInputSchema } from '@happier-dev/protocol/actions/internalTaskActions';

export const InternalTaskPlanCreateInputV1ProtocolSchema = projectZodProtocolSchema(InternalTaskPlanCreateInputSchema);

export { validateTodoGraphV1 } from '@happier-dev/protocol/todos/todoReadinessGraphV1';

export { INTERNAL_TASK_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { readPersistedBackendTargetRefV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import type { PlanStepAgentV1 } from '@happier-dev/protocol/messages/structured/planOutputV1';
import { resolveBundledAgentRoutingIdForContributionIdentityV1 } from '@happier-dev/protocol/plugins/contributionIdentity';

export function readBundledPlanAgentKindV1(agent: PlanStepAgentV1 | undefined): { agent: string; brandPluginId: string } | undefined {
    if (agent === undefined || typeof agent === 'string') return undefined;
    const target = readPersistedBackendTargetRefV2(agent);
    if (target.kind !== 'agent' || target.definitionId !== undefined) return undefined;
    const kind = resolveBundledAgentRoutingIdForContributionIdentityV1(target.identity);
    return kind == null ? undefined : { agent: kind, brandPluginId: target.identity.pluginId };
}

export { WORKFLOW_DEFINITION_CREATE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
