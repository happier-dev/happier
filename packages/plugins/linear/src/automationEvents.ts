import { QualifiedConnectedAccountRefSchema } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolArray, defineProtocolJsonValue, defineProtocolLiteral, defineProtocolObject, defineProtocolString, TriageEntryRefV1Schema,
  type PluginJsonSchema } from '@happier-dev/plugin-sdk/protocol';

import { LINEAR_PLUGIN_ID } from './contracts.js';
import { linearEntryRef } from './source.js';

export const LINEAR_AUTOMATION_SOURCE_CONTRACT_VERSION = 1;
export const LINEAR_AUTOMATION_WEBHOOK_ID = 'automation/linear-events-v1';
export const LINEAR_AUTOMATION_EVENT_IDS = Object.freeze({
  issueAssigned: 'automation/issue-assigned-v1',
  commentMentioned: 'automation/comment-mentioned-v1',
} as const);

const uuid = defineProtocolString({ pattern: '^[0-9a-fA-F-]{36}$' });
const linearAutomationSourceConfigFields = {
  v: defineProtocolLiteral(1),
  teamId: uuid,
  teamName: defineProtocolString({ minLength: 1 }),
  teamKey: defineProtocolString({ minLength: 1 }),
  credentialRef: QualifiedConnectedAccountRefSchema,
  mentionHandle: defineProtocolString({ minLength: 2, pattern: '^@[^\\s@]+$' }),
  assigneeId: uuid.optional(),
  webhookRoutingPolicy: defineProtocolJsonValue(),
};
export const LinearAutomationSourceConfigSchema = defineProtocolObject(linearAutomationSourceConfigFields, { policy: 'closed' });
export const LinearAutomationAssignmentSourceConfigSchema = defineProtocolObject({
  ...linearAutomationSourceConfigFields, assigneeId: uuid,
}, { policy: 'closed' });
export type LinearAutomationSourceConfig = ReturnType<typeof LinearAutomationSourceConfigSchema.parse>;

const linearAutomationSetupInputFields = {
  credentialRef: QualifiedConnectedAccountRefSchema,
  teamId: uuid,
  allowedActorIds: defineProtocolArray(uuid, { minItems: 1 }),
  mentionHandle: defineProtocolString({ minLength: 2, pattern: '^@[^\\s@]+$' }).optional(),
  assigneeId: uuid.optional(),
};
export const LinearAutomationSetupInputSchema = defineProtocolObject(linearAutomationSetupInputFields, { policy: 'closed' });
export const LinearAutomationAssignmentSetupInputSchema = defineProtocolObject({
  ...linearAutomationSetupInputFields, assigneeId: uuid,
}, { policy: 'closed' });
export const LinearWebhookIssueReadInputSchema = defineProtocolObject({
  credentialRef: QualifiedConnectedAccountRefSchema,
  issueId: uuid,
}, { policy: 'closed' });

const nonempty = { type: 'string', minLength: 1 } as const;
export const LinearWebhookIssueSchema = defineProtocolObject({
  id: defineProtocolString({ minLength: 1 }),
  identifier: defineProtocolString({ minLength: 1 }),
  title: defineProtocolString({ minLength: 1 }),
  url: defineProtocolString({ minLength: 1 }),
  team: defineProtocolObject({ id: defineProtocolString({ minLength: 1 }),
    name: defineProtocolString({ minLength: 1 }), key: defineProtocolString({ minLength: 1 }) }, { policy: 'closed' }),
}, { policy: 'closed' });
export const LINEAR_WEBHOOK_ISSUE_JSON_SCHEMA = LinearWebhookIssueSchema.jsonSchema;
const actor = { type: 'object', additionalProperties: false,
  properties: { id: nonempty, name: nonempty }, required: ['id'] } satisfies PluginJsonSchema;
const reviewTargetFields = { entryRef: TriageEntryRefV1Schema };

export const LINEAR_ISSUE_ASSIGNED_TITLE = { key: 'plugins.linear.text.linearIssueAssigned', fallback: 'Linear issue assigned' } as const;

export const LINEAR_AUTOMATION_EVENT_CATALOG = Object.freeze([
  { kind: 'issueAssigned' as const, localId: LINEAR_AUTOMATION_EVENT_IDS.issueAssigned,
    title: LINEAR_ISSUE_ASSIGNED_TITLE, description: { key: 'plugins.linear.text.anIssueWasAssignedToTheConfigured', fallback: 'An issue was assigned to the configured Linear user.' },
    payloadSchema: { type: 'object', additionalProperties: false,
      properties: { issue: LINEAR_WEBHOOK_ISSUE_JSON_SCHEMA, actor, reviewTarget: defineProtocolObject({
        ...reviewTargetFields, assignment: defineProtocolLiteral(true),
      }, { policy: 'closed' }).jsonSchema },
      required: ['issue', 'actor'] } satisfies PluginJsonSchema },
  { kind: 'commentMentioned' as const, localId: LINEAR_AUTOMATION_EVENT_IDS.commentMentioned,
    title: { key: 'plugins.linear.text.linearCommentMentioned', fallback: 'Linear comment mentioned' }, description: { key: 'plugins.linear.text.aCommentContainsTheConfiguredMentionPhrase', fallback: 'A comment contains the configured mention phrase.' },
    payloadSchema: { type: 'object', additionalProperties: false,
      properties: { issue: LINEAR_WEBHOOK_ISSUE_JSON_SCHEMA, actor, commentBody: nonempty,
        reviewTarget: defineProtocolObject(reviewTargetFields, { policy: 'closed' }).jsonSchema },
      required: ['issue', 'actor', 'commentBody'] } satisfies PluginJsonSchema },
]);

type RecordValue = Readonly<Record<string, unknown>>;
function record(value: unknown): RecordValue | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : null;
}
function nonemptyString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

export type LinearWebhookIssue = Readonly<{
  id: string; identifier: string; title: string; url: string;
  team: Readonly<{ id: string; name: string; key: string }>;
}>;
export type LinearWebhookAutomationEvent = Readonly<{
  kind: keyof typeof LINEAR_AUTOMATION_EVENT_IDS;
  issue: LinearWebhookIssue;
  actor: Readonly<{ id: string; name?: string }>;
  reviewTarget: Readonly<{ entryRef: ReturnType<typeof linearEntryRef>; assignment?: true }>;
  commentBody?: string;
  occurredAt: number;
}>;

function readIssue(value: unknown, config: Pick<LinearAutomationSourceConfig, 'teamId' | 'teamName' | 'teamKey'>): LinearWebhookIssue | null {
  const data = record(value);
  if (!data) return null;
  const id = nonemptyString(data.id);
  const identifier = nonemptyString(data.identifier);
  const title = nonemptyString(data.title);
  const url = nonemptyString(data.url);
  const teamData = record(data.team);
  const teamId = nonemptyString(teamData?.id) ?? nonemptyString(data.teamId);
  if (!id || !identifier || !title || !url || !teamId) return null;
  return { id, identifier, title, url,
    team: { id: teamId, name: nonemptyString(teamData?.name) ?? config.teamName,
      key: nonemptyString(teamData?.key) ?? config.teamKey } };
}

function containsMention(body: string, mentionHandle: string): boolean {
  const text = body.toLocaleLowerCase();
  const handle = mentionHandle.toLocaleLowerCase();
  let start = 0;
  while (true) {
    const at = text.indexOf(handle, start);
    if (at < 0) return false;
    const before = at === 0 ? '' : text[at - 1]!;
    const after = text[at + handle.length] ?? '';
    if (!/[\p{L}\p{N}_@]/u.test(before) && !/[\p{L}\p{N}_]/u.test(after)) return true;
    start = at + handle.length;
  }
}

export function readLinearWebhookTriggerKind(bodyValue: unknown,
  config: Pick<LinearAutomationSourceConfig, 'mentionHandle' | 'assigneeId'>,
): keyof typeof LINEAR_AUTOMATION_EVENT_IDS | null {
  const body = record(bodyValue);
  const data = record(body?.data);
  if (!body || !data) return null;
  if (body.type === 'Issue' && (body.action === 'create' || body.action === 'update')) {
    return config.assigneeId && data.assigneeId === config.assigneeId
      && (body.action === 'create' || Object.hasOwn(record(body.updatedFrom) ?? {}, 'assigneeId'))
      ? 'issueAssigned' : null;
  }
  if (body.type === 'Comment' && (body.action === 'create' || body.action === 'update')) {
    const text = nonemptyString(data.body);
    return text && containsMention(text, config.mentionHandle) ? 'commentMentioned' : null;
  }
  return null;
}

/** Projects only provider facts from the signed body; Automation admission owns trigger policy. */
export function normalizeLinearWebhookAutomationEvent(input: Readonly<{
  eventType: string | undefined;
  body: unknown;
  config: Pick<LinearAutomationSourceConfig, 'teamId' | 'teamName' | 'teamKey' | 'mentionHandle' | 'assigneeId'>;
  issue?: unknown;
}>): LinearWebhookAutomationEvent | 'offTeam' | null {
  const body = record(input.body);
  const data = record(body?.data);
  const sourceActor = record(body?.actor);
  if (!body || !data || !sourceActor || sourceActor.type !== 'user') return null;
  const actorId = nonemptyString(sourceActor.id);
  if (!actorId || (input.eventType && body.type !== input.eventType)) return null;
  const actorName = nonemptyString(sourceActor.name);
  const actor = { id: actorId, ...(actorName ? { name: actorName } : {}) };
  const occurredAt = typeof body.webhookTimestamp === 'number' ? body.webhookTimestamp
    : Date.parse(typeof body.createdAt === 'string' ? body.createdAt : '');
  if (!Number.isFinite(occurredAt)) return null;

  const kind = readLinearWebhookTriggerKind(body, input.config);
  if (!kind) return null;
  const issue = readIssue(kind === 'issueAssigned' ? data : input.issue, input.config);
  if (!issue || (kind === 'commentMentioned' && data.issueId !== issue.id)) return null;
  if (issue.team.id !== input.config.teamId) return 'offTeam';

  const commentBody = kind === 'commentMentioned' ? nonemptyString(data.body) : null;
  const reviewTarget = { entryRef: linearEntryRef(issue.id),
    ...(kind === 'issueAssigned' ? { assignment: true as const } : {}) };
  return { kind, issue, actor, occurredAt, reviewTarget, ...(commentBody ? { commentBody } : {}) };
}

export const LINEAR_AUTOMATION_EVENT_REF = (kind: keyof typeof LINEAR_AUTOMATION_EVENT_IDS) => ({
  pluginId: LINEAR_PLUGIN_ID, localId: LINEAR_AUTOMATION_EVENT_IDS[kind],
});
