import { projectZodProtocolSchema } from '@happier-dev/protocol/plugins/actions/internalProtocolZodAdapter';
import { ResourceCallerAccessV1Schema, type ResourceCallerAccessV1 } from '@happier-dev/protocol/teams/resourceGrantAccessV1';
import type { ProtocolComposableSchema } from './protocolFacade.js';

export const ResourceCallerAccessV1ProtocolSchema: ProtocolComposableSchema<ResourceCallerAccessV1> =
    projectZodProtocolSchema(ResourceCallerAccessV1Schema);

export {
    TodoAssigneeV1ProtocolSchema,
    TodoClaimAttemptBindingV1ProtocolSchema,
    TodoClaimMutationV1ProtocolSchema,
    TodoReadinessV1ProtocolSchema,
    deriveTodoClaimReleaseV1,
    type TodoClaimObservationV1,
    type TodoReadinessV1,
} from '@happier-dev/protocol/todos/todoSessionLinkV1';
