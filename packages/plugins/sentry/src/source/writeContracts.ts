import { defineProtocolLiteral, defineProtocolObject, defineProtocolString, defineProtocolUnion } from '@happier-dev/plugin-sdk/protocol';
import {
  TriageConfiguredSourceConnectedAccountInstanceV1Schema,
  TriageEntryRefV1Schema,
  TriageSourceConnectedAccountBindingV1Schema,
  TriageSourceEntryLocalRefV1Schema,
  TriageTaskWriteResultV1Schema,
} from '@happier-dev/triage-protocol/v1';

const target = {
  v: defineProtocolLiteral(1),
  instance: TriageConfiguredSourceConnectedAccountInstanceV1Schema,
  localRef: TriageSourceEntryLocalRefV1Schema,
};

export const SentryIssueWriteInputV1Schema = defineProtocolObject(target, { policy: 'closed' });
export const SentryIssueStatusInputV1Schema = defineProtocolUnion([
  SentryIssueWriteInputV1Schema,
  defineProtocolObject({
    v: defineProtocolLiteral(1),
    issueRef: TriageEntryRefV1Schema,
    status: defineProtocolUnion([defineProtocolLiteral('resolved'), defineProtocolLiteral('unresolved')]),
    instance: defineProtocolObject({ binding: TriageSourceConnectedAccountBindingV1Schema }, { policy: 'closed' }).optional(),
  }, { policy: 'closed' }),
]);
export const SentryIssueStatusResultV1Schema = defineProtocolUnion([
  TriageTaskWriteResultV1Schema,
  defineProtocolObject({
    kind: defineProtocolLiteral('not_connected'),
    summary: defineProtocolString(),
  }, { policy: 'closed' }),
]);
export const SentryIssueAssignInputV1Schema = defineProtocolObject({
  ...target,
  assignee: defineProtocolUnion([defineProtocolObject({
    type: defineProtocolUnion([defineProtocolLiteral('user'), defineProtocolLiteral('team')]),
    id: defineProtocolString({ pattern: '^[0-9]+$' }),
  }, { policy: 'closed' }), defineProtocolLiteral(null)]),
}, { policy: 'closed' });
