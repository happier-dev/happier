import { lazyZodSchema } from '../lazyZodSchema.js';
import { z } from '../zodRuntimePolicy.js';

import {
  ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1, ACTION_ID_FAMILIES_V1, ACTION_IDS, ActionIdSchema, LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1, MCP_APP_RESOURCE_READ_ACTION_ID_V1, MCP_APP_TOOL_CALL_ACTION_ID_V1, SESSION_MESSAGE_REACTION_MUTATE_ACTION_ID_V1,
  REVIEW_SETTLE_ROUND_ACTION_ID_V1, SESSION_WAKE_ACTION_IDS_V1, SUPPORTER_GITHUB_LINK_ACTION_ID_V1, type ActionId } from './actionIds.js';
import { DISCUSSION_REACTION_MUTATE_ACTION_ID_V1 } from '../discussions/idsV1.js';
import { WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1 } from '../workflows/workflowEffectActionIdsV1.js';
import { REVIEW_HUMAN_ACTION_IDS_V1 } from './actionIdsReviewHumanV1.js';
import { HOME_DEVICE_CERTIFICATE_ACTIONS, type HomeDeviceCertificateActionId } from './specs/machineConnectionActionIdsV1.js';

/** Host lifecycle/plumbing operations that are not author-facing Actions. */
export const INTERNAL_ACTION_REASONS = Object.freeze({
  'session.handoff.prepare_target': 'Private handoff lifecycle preparation phase; users invoke session.handoff instead.',
  'session.handoff.prepare_target_result.get': 'Private handoff coordination receipt read; session.handoff.status.get is the user projection.',
  'session.handoff.commit': 'Private handoff lifecycle commit phase; users invoke session.handoff instead.',
  'session.handoff.abort': 'Private handoff lifecycle abort phase; users invoke session.handoff instead.',
  'sessions.subagents.watch': 'Legacy Session RPC snapshot; authors use subagent list and get.',
  'sessions.subagents.upsert': 'Host lifecycle projection maintenance; user operations use the planning/delegation Actions.',
  'sessions.subagents.updateStatus': 'Host lifecycle projection maintenance; user operations use the planning/delegation Actions.',
  'sessions.subagents.complete': 'Host lifecycle projection maintenance; user operations use the planning/delegation Actions.',
  'sessions.external.takeover': 'Released direct-session compatibility stub; current clients use sessions.external.takeover.start.',
  'devices.simulator.input.orientation': 'Stock scrcpy has no absolute-orientation producer; the simulator backing owner marks this Action statically unbacked.',
  'sessions.runner.activation.create': 'Creator-local package custody and endpoint consent make this an interactive Happier client operation.',
  'sessions.runner.activation.get': 'Creator-local Runner activation projection; external API exposure is intentionally withheld in v1.',
  'sessions.runner.activation.cancel': 'Creator-local cancellation preserves device custody and synchronized draft correspondence.',
  'session.presentation.apply': 'Ephemeral current-viewer command; trusted plugins use the public current-Session presentation service while Agents use this host-stamped Action.',
  [SESSION_MESSAGE_REACTION_MUTATE_ACTION_ID_V1]: 'A person reacts using the Session’s content key on its Home.',
  [DISCUSSION_REACTION_MUTATE_ACTION_ID_V1]: 'A person reacts from a mounted Discussion with its content key.',
  [MCP_APP_RESOURCE_READ_ACTION_ID_V1]: 'Only the mounted Session tool item opens its MCP App resource.',
  [MCP_APP_TOOL_CALL_ACTION_ID_V1]: 'Only the live Session MCP App host admits its guest tool calls.',
  [REVIEW_SETTLE_ROUND_ACTION_ID_V1]: 'Only an admitted Workflow step settles the Review round from reviewer receipts.',
  [WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1]: 'Only an admitted Workflow step evaluates the experiment’s retained readings.',
  'teams.invitations.accept.prepareApproval': 'Authenticated host preparation exchanges an invitation bearer for Account-bound deferred-approval custody; callers invoke teams.invitations.accept.',
} as const satisfies Readonly<Partial<Record<ActionId, string>>>);

export type InternalActionId = keyof typeof INTERNAL_ACTION_REASONS;

export const INTERNAL_ACTION_IDS = Object.freeze(
  Object.keys(INTERNAL_ACTION_REASONS) as InternalActionId[],
);

const INTERNAL_ACTION_ID_SET = new Set<ActionId>(INTERNAL_ACTION_IDS);

export function isInternalActionId(actionId: string): actionId is InternalActionId {
  return INTERNAL_ACTION_ID_SET.has(actionId as ActionId);
}

export function isWorkflowStepOnlyActionIdV1(actionId: string): boolean {
  return actionId === REVIEW_SETTLE_ROUND_ACTION_ID_V1 || actionId === WORKFLOW_EXPERIMENT_EVALUATE_ACTION_ID_V1;
}

/** Interactive Account operations whose inputs or outputs contain human credentials. */
export const HUMAN_SECRET_API_EXCLUSION_REASONS = Object.freeze({
  'account.password.enroll': 'Password enrollment carries a prepared password credential and reauthentication proof material.',
  'account.password.change': 'Password change accepts current/new password or E2EE proof material.',
  'account.password.remove': 'Password removal accepts current-password or E2EE proof material.',
  'account.email.change.request': 'Sign-in email replacement starts an interactive identity-verification ceremony.',
} as const satisfies Readonly<Partial<Record<ActionId, string>>>);

export type HumanSecretApiExcludedActionId = keyof typeof HUMAN_SECRET_API_EXCLUSION_REASONS;

export const HUMAN_SECRET_API_EXCLUSION_ACTION_IDS = Object.freeze(
  Object.keys(HUMAN_SECRET_API_EXCLUSION_REASONS) as HumanSecretApiExcludedActionId[],
);

const HUMAN_SECRET_API_EXCLUSION_ACTION_ID_SET = new Set<ActionId>(
  HUMAN_SECRET_API_EXCLUSION_ACTION_IDS,
);

export function isHumanSecretApiExcludedActionId(
  actionId: string,
): actionId is HumanSecretApiExcludedActionId {
  return HUMAN_SECRET_API_EXCLUSION_ACTION_ID_SET.has(actionId as ActionId);
}

const currentWindowPluginExclusions = Object.fromEntries(
  ACTION_ID_FAMILIES_V1.current_ui_context.map(actionId => [
    actionId,
    'Current Window Actions require admission through the mounted client. Plugins use their invocation context.',
  ]),
) as Readonly<Record<(typeof ACTION_ID_FAMILIES_V1.current_ui_context)[number], string>>;

/** Preserve the published refusal for existing plugins that submit a Window Action. */
export function readPluginSurfaceRefusal(actionId: ActionId) {
  if (Object.hasOwn(currentWindowPluginExclusions, actionId)) {
    return { code: 'unsupported_action', message: 'current_ui_context_not_mounted' } as const;
  }
}

const appInvocationOnlyExclusions = Object.fromEntries(
  Object.values(HOME_DEVICE_CERTIFICATE_ACTIONS.ids).map(actionId => [
    actionId, HOME_DEVICE_CERTIFICATE_ACTIONS.appInvocationRequirement,
  ]),
) as Readonly<Record<HomeDeviceCertificateActionId, string>>;

export type AppInvocationOnlyActionId = keyof typeof appInvocationOnlyExclusions;

export function isAppInvocationOnlyActionId(actionId: string): actionId is AppInvocationOnlyActionId {
  return Object.hasOwn(appInvocationOnlyExclusions, actionId);
}

/**
 * The one policy owner for Actions omitted from trusted-plugin discovery and
 * invocation. It is intentionally independent of ActionSpec payload schemas so
 * foundational Plugin UI schemas can reference it without creating a module
 * initialization cycle through the full Action registry.
 */
export const PLUGIN_SURFACE_EXCLUSION_REASONS = Object.freeze({
  ...Object.fromEntries(SESSION_WAKE_ACTION_IDS_V1.map(actionId => [actionId,
    'Scheduled wake control belongs to the calling Session’s live Agent tool host.',
  ])) as Readonly<Record<(typeof SESSION_WAKE_ACTION_IDS_V1)[number], string>>,
  ...currentWindowPluginExclusions,
  ...appInvocationOnlyExclusions,
  'supporter.code.apply': 'A supporter code is a bearer credential entered by the present person.',
  [SUPPORTER_GITHUB_LINK_ACTION_ID_V1]: 'Linking GitHub requires interactive OAuth on the current device.',
  'github.star': 'Starring requires a direct user interaction.',
  [REVIEW_HUMAN_ACTION_IDS_V1.submitVerdict]: 'Only the requested person may submit their own Review verdict.',
  'computer.secret.fill': 'Confidential filling belongs to the present person through its native input owner.',
  [ACCOUNT_HOSTED_WORKFLOWS_SET_ACTION_ID_V1]: 'Only the present person in the app may let a Home read encrypted Workflows.',
  'secrets.shared.reveal': 'Only the present person in the app may display a Saved Secret.',
  ...INTERNAL_ACTION_REASONS,
  [LOCAL_SERVICE_DATABASE_FINDING_REPLACE_ACTION_ID_V1]: 'Private Workflow trigger save delivery to the Service starter.',
  'plugin.webhook.delivery.movePending': 'Host-requestable delivery control through UI/CLI/Agent/MCP; direct plugin admission stays withheld.',
  'sessions.external.candidates.list': 'Machine/source-scoped discovery seam; authors use SessionsService.external.list, which delegates to this same candidate-query owner.',
  'sessions.external.candidate.delete': 'Host-synthesized destructive control over an Agent-owned session record; the External Sessions contribution deliberately owns discovery and transcripts only, never Agent session lifecycle.',
  'sessions.external.link.ensure': 'Machine/source-scoped linking seam; authors use SessionsService.external.attach, which delegates to this same idempotent link operation.',
  'sessions.external.follow': 'Ephemeral viewer lease seam; authors use SessionsService.external.followTranscript, which owns dynamic follow lifetime and cleanup.',
  'sessions.external.unfollow': 'Ephemeral viewer lease cleanup seam; authors close SessionsService.external.followTranscript rather than invoking a low-level lease Action.',
  'sessions.external.transcript.page': 'Machine/source-scoped transcript seam; authors use SessionsService.external.readTranscript.',
  'sessions.external.transcript.readAfter': 'Machine/source-scoped transcript seam; authors use SessionsService.external.readTranscript.',
  'sessions.external.takeover.start': 'Raw durable takeover Start; SessionsService.external.takeover privately delegates to it and is the documented author workflow.',
  'plugins.change.decline':
    'Only the App that showed a plugin review answers it for the person.',
} as const satisfies Readonly<Partial<Record<ActionId, string>>>);

export type PluginSurfaceExcludedActionId = keyof typeof PLUGIN_SURFACE_EXCLUSION_REASONS;

export const PLUGIN_SURFACE_EXCLUSION_ACTION_IDS = Object.freeze(
  Object.keys(PLUGIN_SURFACE_EXCLUSION_REASONS) as PluginSurfaceExcludedActionId[],
);

const PLUGIN_SURFACE_EXCLUSION_ACTION_ID_SET = new Set<ActionId>(
  PLUGIN_SURFACE_EXCLUSION_ACTION_IDS,
);

export function isPluginSurfaceExcludedActionId(
  actionId: string,
): actionId is PluginSurfaceExcludedActionId {
  return PLUGIN_SURFACE_EXCLUSION_ACTION_ID_SET.has(actionId as ActionId);
}

export type PluginInvocableActionId = Exclude<
  ActionId,
  InternalActionId | PluginSurfaceExcludedActionId
>;

export const PLUGIN_INVOCABLE_ACTION_IDS = Object.freeze(
  ACTION_IDS.filter((actionId): actionId is PluginInvocableActionId => (
    !isPluginSurfaceExcludedActionId(actionId)
  )),
);

export const PluginInvocableActionIdSchema = lazyZodSchema(() => {
  const schema = z.enum(PLUGIN_INVOCABLE_ACTION_IDS, { error: 'Action is not available on the Plugin surface' });
  // Capability declarations already carry ActionIdSchema. Share that vocabulary
  // and this same policy's exclusions instead of publishing a second full list.
  const projection = z.intersection(ActionIdSchema, z.unknown().check(z.meta({
    not: { enum: PLUGIN_SURFACE_EXCLUSION_ACTION_IDS },
  })));
  schema._zod.processJSONSchema = (context, _json, params) => {
    z.core.process(projection, context, params);
    context.seen.get(schema)!.ref = projection;
  };
  return schema;
});
