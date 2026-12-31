import { BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID } from '../../account/notifications/notifyMeV1.js';
import { BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID } from '../../account/settings/notificationChannels.js';
import { INBOX_GET_ACTION_ID_V1, SESSION_ACTIVITY_GET_ACTION_ID_V1,
  SESSION_LIST_ACTION_ID_V1, WORKFLOW_RUN_LIST_ACTION_ID_V1 } from '../../actions/actionIds.js';
import type { WorkflowTriggerAddRequestV1, SessionTriggerDefinitionInputV1 } from '../triggers/workflowTriggerActionsV1.js';
import { NOTIFICATION_NOTIFY_ME_ACTION_ID } from '../../actions/notificationConfigurationActionIds.js';
import type { WorkflowDefinitionV1 } from '../workflowV1.js';
import { input, literal, result } from './definitionParts.js';

export const MORNING_DIGEST_LEADS_INPUT = 'leads';
export const MORNING_DIGEST_LEAD_READS = 'lead-reads';
export const MORNING_DIGEST_RETURNED = 'returned-documents-and-files';
export const MORNING_DIGEST_DECISIONS = 'decisions';

const selectedLeads = input(MORNING_DIGEST_LEADS_INPUT);
const leadSession = { kind: 'item', field: 'value' } as const;
const continueOnFailure = { then: 'continue' } as const;

export const morningDigest: WorkflowDefinitionV1 = {
  version: 1,
  defaults: {},
  inputs: [{ name: MORNING_DIGEST_LEADS_INPUT, required: true, valueType: 'json' }],
  blocks: [
    { kind: 'loop', id: MORNING_DIGEST_LEAD_READS, name: 'Read the selected leads',
      repetition: { kind: 'items', items: selectedLeads, execution: 'sequential', failurePolicy: 'collect_outcomes' },
      body: [
        { kind: 'action', id: 'awareness', name: 'Read lead state', actionId: SESSION_ACTIVITY_GET_ACTION_ID_V1, onFailure: continueOnFailure,
          input: { sessionId: leadSession, view: literal('awareness') } },
        { kind: 'action', id: 'recap', name: 'Read lead changes', actionId: SESSION_ACTIVITY_GET_ACTION_ID_V1, onFailure: continueOnFailure,
          input: { sessionId: leadSession, view: literal('recap') } },
        { kind: 'action', id: 'helpers', name: 'Read lead helpers', actionId: SESSION_LIST_ACTION_ID_V1, onFailure: continueOnFailure,
          input: { underSessionId: leadSession, view: literal('awareness') } },
        { kind: 'action', id: 'runs', name: 'Read lead runs', actionId: WORKFLOW_RUN_LIST_ACTION_ID_V1, onFailure: continueOnFailure,
          input: { underSessionId: leadSession } },
      ],
    },
    { kind: 'action', id: MORNING_DIGEST_RETURNED, name: 'Read returned documents and files', actionId: 'artifact.list', onFailure: continueOnFailure,
      input: { returned: { kind: 'object', fields: { sessionIds: selectedLeads } } } },
    { kind: 'action', id: MORNING_DIGEST_DECISIONS, name: 'Read decisions', actionId: INBOX_GET_ACTION_ID_V1, onFailure: continueOnFailure,
      input: { projection: literal('decisions'), sources: selectedLeads } },
    { kind: 'action', id: 'private-notice', name: 'Send private notice', actionId: NOTIFICATION_NOTIFY_ME_ACTION_ID, onFailure: continueOnFailure,
      input: { title: literal('Morning digest'), message: literal('Open the run to read your morning digest.'),
        channels: literal([BUILT_IN_INBOX_NOTIFICATION_CHANNEL_ID, BUILT_IN_EXPO_PUSH_NOTIFICATION_CHANNEL_ID]) } },
  ],
  finalOutput: result(MORNING_DIGEST_LEAD_READS),
};

export function prepareMorningDigestScheduleV1(params: Readonly<{
  project: NonNullable<WorkflowTriggerAddRequestV1['project']>;
  trigger: Extract<SessionTriggerDefinitionInputV1, { kind: 'schedule' }>;
  leads: readonly string[];
}>): WorkflowTriggerAddRequestV1 {
  return { target: { kind: 'inline', definition: morningDigest }, project: params.project,
    trigger: params.trigger, inputs: { [MORNING_DIGEST_LEADS_INPUT]: [...params.leads] } };
}
