import type { SessionAuthoringFieldId } from '@/components/sessions/authoring/controls/sessionAuthoringFieldControls';

/** Shared composer chips for new Sessions and Workflow authoring, in reading order. */
export const SESSION_COMPOSER_CHIP_FIELDS: readonly SessionAuthoringFieldId[] = [
    'agentTarget',
    'connectedServices',
    'permissionMode',
    'approvalProfileId',
];
