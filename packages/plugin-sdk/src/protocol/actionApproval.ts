import { ApprovalProfileIdV1ProtocolSchema as protocolApprovalProfileIdSchema } from '@happier-dev/protocol/actions/approvalProfiles';
import { ActionApprovalRequestCreatedResultProtocolSchema } from '@happier-dev/protocol/actions/actionExecutionResult';

import type { ActionApprovalRequestCreatedResult } from '../actions/dtos/pluginActionDtoSupport.generated.js';
import type { ProtocolComposableSchema } from './protocolFacade.js';

export const ApprovalProfileIdV1ProtocolSchema: ProtocolComposableSchema<string> = protocolApprovalProfileIdSchema;
export { EXTERNAL_RESTRICTED_APPROVAL_PROFILE_ID, resolveDefaultSessionApprovalProfileIdForSource } from '@happier-dev/protocol/actions/approvalProfiles';

/** A policy deferral is a pending approval, distinct from every Action's domain result. */
export const ProtocolActionApprovalRequestCreatedResultSchema: ProtocolComposableSchema<ActionApprovalRequestCreatedResult> = ActionApprovalRequestCreatedResultProtocolSchema;
