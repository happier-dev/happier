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

export { admitSelectedTaskStartsV1 } from '@happier-dev/protocol/actions/internalTaskActions';

export { validateTodoGraphV1 } from '@happier-dev/protocol/todos/todoReadinessGraphV1';
