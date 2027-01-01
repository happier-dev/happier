import { WORKFLOW_RUN_REVISION_MEMBER_ORDINAL_V1 } from '@happier-dev/protocol/workflows/workflowRunStorageV1';

export const workflowRunRevisionSlot = { parentRecordId: null, memberOrdinal: BigInt(WORKFLOW_RUN_REVISION_MEMBER_ORDINAL_V1) } as const;
