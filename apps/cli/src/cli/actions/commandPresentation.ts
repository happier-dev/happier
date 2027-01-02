import { ACTION_ID_FAMILIES_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1 } from '@happier-dev/protocol/machines/reachability/actionIdsV1';
import type { AccountProfileResponse } from '@happier-dev/protocol/account/profile';
import type { ActionId } from '@happier-dev/protocol';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import type { CliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import type { WorkflowAuthoringActionId } from '@happier-dev/protocol/actions/workflowAuthoringAction';
import { PROJECT_SETUP_SET_ACTION_ID_V1 } from '@happier-dev/protocol/actions/projectActionIdsV1';

import { MCP_SERVER_TEST_ACTION_ID_V1 } from '@happier-dev/protocol/mcp/servers/serverActionIdsV1';

import type { CompiledActionCliCommand } from './compileSingleCommand';

export { actionCliEnvelopeKind } from './commandPresentationMetadata';

export type ActionCliPresentationContext = Readonly<{
  command: CompiledActionCliCommand;
  json: boolean;
  /** The canonical Action input this invocation used, after binding. */
  input: Readonly<Record<string, unknown>>;
  /** Validated friendly caller input, including presentation-only fields. */
  callerInput: Readonly<Record<string, unknown>>;
  /** Display inventory from the direct CLI caller's signed-in Home. */
  readConnectedAccountsProfile?: () => Promise<Pick<AccountProfileResponse, 'id' | 'connectedAccountGroupsV4'>>;
}>;

/** What a result classifier may read: the executed Action, never argv or the compiled command. */
export type ActionCliClassificationContext = Readonly<{ actionId: ActionId }>;

export type ActionCliFailure = CliActionFailure;

/**
 * Command-owned presentation over an already executed canonical result.
 *
 * A presenter may not parse argv, change Action input, choose a target or invoke
 * another Action: by the time it runs, the invocation is finished. It exists so
 * migrating a command's *input* grammar to the compiler does not regress its
 * human output or its released JSON shape.
 */
export type ActionCliPresentation = Readonly<{
  /** Overrides the derived envelope kind, for a compatibility spelling. */
  envelopeKind?: (command: CompiledActionCliCommand) => string;
  /**
   * Demotes a canonical success whose payload says the operation did not take
   * effect. An Action may declare its whole outcome union as successful output
   * (typed consumers read the status); the CLI must not print success or exit
   * zero for such a payload. Return `null` to present the payload as success.
   * The returned failure flows through `failureFields` and `describeFailure`.
   */
  classifyResult?: (
    payload: unknown,
    context: ActionCliClassificationContext,
  ) => ActionCliFailure | null;
  /** Returns true when it fully presented the payload. */
  presentSuccess?: (
    payload: unknown,
    context: ActionCliPresentationContext,
  ) => boolean | Promise<boolean>;
  /** Extra JSON error fields, such as a retry identity. */
  failureFields?: (
    failure: ActionCliFailure,
    context: ActionCliPresentationContext,
  ) => Readonly<Record<string, unknown>> | null;
  /** Receipt data retained when an Action result is presented as a CLI failure. */
  failureData?: (
    failure: ActionCliFailure,
    context: ActionCliPresentationContext,
  ) => Readonly<Record<string, unknown>> | null;
  describeSuccessDetail?: (payload: unknown) => string | null;
  /** Extra human guidance appended to the failure message. */
  describeFailure?: (
    failure: ActionCliFailure,
    context: ActionCliPresentationContext,
  ) => string | null;
  /**
   * What a person must know about an operation that took effect but left
   * something undone. The generic invocation routes print it on stderr beside
   * the unchanged result; JSON and MCP callers read the typed field instead.
   */
  describeSuccessWarning?: (payload: unknown) => string | null | Promise<string | null>;
}>;

const ACTION_POLICY_PRESENTATION: ActionCliPresentation = {
  describeSuccessWarning: payload => readRecord(payload).schedulesKeepEarlierChoice === true
    ? 'Some of your schedules may still use your earlier choice until you open the Happier app.' : null,
};

const INTERNAL_TASK_FAILURE_MESSAGES = {
  failed: 'The Task request failed.',
  refused: 'The Task request was refused.',
  unavailable: 'Tasks are unavailable.',
  uncertain: 'Could not confirm the Task change.',
  unknown: 'Could not confirm the Task change.',
} as const;

const INTERNAL_TASK_PRESENTATION: ActionCliPresentation = {
  classifyResult: (payload) => {
    const { status, reason } = readRecord(payload);
    if (typeof status !== 'string' || !Object.hasOwn(INTERNAL_TASK_FAILURE_MESSAGES, status)) return null;
    const errorCode = typeof reason === 'string' && reason ? reason : status;
    const errorMessage = errorCode === 'account_storage_currentness_unavailable'
      ? 'Could not open Account storage. Check your connection to your Home and that this device can read your Account data.'
      : INTERNAL_TASK_FAILURE_MESSAGES[status as keyof typeof INTERNAL_TASK_FAILURE_MESSAGES];
    return { errorCode, errorMessage, details: payload };
  },
};

async function loadWorkflowAuthoringPresentation(): Promise<ActionCliPresentation> {
  const { WorkflowDraftGetResultV1Schema } = await import('@happier-dev/protocol/actions/workflowAuthoringAction');
  return {
    classifyResult: (payload) => {
      const result = WorkflowDraftGetResultV1Schema.parse(payload);
      if (result.status === 'refused') return { errorCode: result.reason, details: result };
      if (result.status === 'unavailable') return { errorCode: result.status, details: result };
      return null;
    },
  };
}

async function loadProjectOpenPresentation(): Promise<ActionCliPresentation> {
  const { OpenProjectResultV1Schema, projectOpenProjectRefusalV1 } =
    await import('@happier-dev/protocol/projects/openProjectV1');
  const { normalizeActionExecuteResult } = await import('@/cli/commands/session/shared/normalizeActionExecuteResult');
  return {
    presentSuccess: (payload, context) => {
      if (!context.json) {
        const { data } = OpenProjectResultV1Schema.safeParse(payload);
        if (data?.kind === 'opened' && data.copyCleanupFailure) {
          console.error('The files were copied, but the receiving computer couldn’t finish cleaning up.');
        }
      }
      return false;
    },
    classifyResult: (payload) => {
      const { data } = OpenProjectResultV1Schema.safeParse(payload);
      if (data?.kind !== 'refused') return null;
      const failure = normalizeActionExecuteResult(projectOpenProjectRefusalV1(data));
      return failure.ok ? null : failure;
    },
  };
}

async function loadProjectSetupPresentation(): Promise<ActionCliPresentation> {
  const { ProjectSetupSetOutputV1Schema } = await import('@happier-dev/protocol/projects/projectSetupSetV1');
  return {
    describeSuccessWarning: (payload) => {
      const { data } = ProjectSetupSetOutputV1Schema.safeParse(payload);
      if (!data?.ok) return null;
      if ('addedNames' in data) {
        return data.alreadyPresentNames.length
          ? `Already in private Project setup: ${data.alreadyPresentNames.join(', ')}`
          : null;
      }
      if (data.effectiveDefinition !== null) return null;
      const reason = data.compositionUnavailable;
      return reason.code === 'invalid_manifest'
        ? 'Combined Project setup is unavailable. The repository Project file needs fixing.'
        : `Combined Project setup is unavailable. The repository Project file could not be read (${reason.failureCause?.errorCode ?? reason.code}).`;
    },
  };
}

async function loadProviderOutputPresentation(): Promise<ActionCliPresentation> {
  const { readProviderOutputRefusalV1 } = await import('@happier-dev/protocol/providers/refusalTextV1');
  return { classifyResult: payload => {
    const refusal = readProviderOutputRefusalV1(payload);
    return refusal && { errorCode: refusal.errorCode, errorMessage: refusal.error, details: refusal.details };
  } };
}

/**
 * One bounded CLI-local presentation map keyed by canonical Action ID. It holds
 * no paths, input fields, validation, authorization, routing or execution: an
 * Action without an entry uses the generic presenter, so this is composition
 * rather than a second command registry. Entries load lazily for the same reason
 * command handlers do — presenting one Action must not pull every other Action's
 * output module into a cold CLI start.
 */
function loadMachineReachabilityPresentation(actionId: ActionId): () => Promise<ActionCliPresentation> {
  return async () => {
    const { describeMachineReachabilityActionWarning } = await import('@happier-dev/protocol/actions/actionApprovalPresentation');
    return { describeSuccessWarning: payload => describeMachineReachabilityActionWarning(actionId, payload) };
  };
}

function describePublicLinkEnd(expiresAt: unknown): string | null {
  if (expiresAt === null) return 'Never expires';
  return typeof expiresAt === 'number' ? `Expires on ${new Date(expiresAt).toISOString()}` : null;
}

const PRESENTATION_LOADERS: Partial<Record<ActionId, () => Promise<ActionCliPresentation>>> = {
  ...Object.fromEntries([
    ...ACTION_ID_FAMILIES_V1.internal_tasks,
    ...ACTION_ID_FAMILIES_V1.list_reorder.filter(id => id.startsWith('tasks.internal.')),
    ...ACTION_ID_FAMILIES_V1.todo_session_link,
  ].map(id => [id, async () => INTERNAL_TASK_PRESENTATION])),
  [MCP_SERVER_TEST_ACTION_ID_V1]: async () => {
    const { McpEventListFailureSchema } = await import('@happier-dev/protocol/mcp/servers/daemonRpcV1');
    return {
      describeSuccessWarning(payload) {
        const warning = McpEventListFailureSchema.safeParse(readRecord(payload).eventListFailure);
        if (!warning.success) return null;
        switch (warning.data) {
          case 'wrong_answer': return 'Couldn’t read events. The server returned an invalid list.';
          case 'refused': return 'Couldn’t read events. The server refused the request.';
          case 'no_answer': return 'Couldn’t read events. The server didn’t answer.';
        }
      },
      async presentSuccess(payload, { json }) {
        if (!json) await printActionCliSuccessWarning(MCP_SERVER_TEST_ACTION_ID_V1, payload);
        return false;
      },
    };
  },
  [MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1]: loadMachineReachabilityPresentation(MACHINE_REACHABILITY_CONFIGURE_ACTION_ID_V1),
  [APPROVAL_REQUEST_GET_ACTION_ID_V1]: loadMachineReachabilityPresentation(APPROVAL_REQUEST_GET_ACTION_ID_V1),
  ...{
    'workflow.authoring.conversation.bind': loadWorkflowAuthoringPresentation,
    'workflow.authoring.draft.get': loadWorkflowAuthoringPresentation,
    'workflow.authoring.draft.edit': loadWorkflowAuthoringPresentation,
    'workflow.authoring.draft.undo': loadWorkflowAuthoringPresentation,
    'workflow.authoring.draft.redo': loadWorkflowAuthoringPresentation,
    'workflow.authoring.draft.save': loadWorkflowAuthoringPresentation,
    'workflow.authoring.draft.discard': loadWorkflowAuthoringPresentation,
    'workflow.run.review.draft.set': loadWorkflowAuthoringPresentation,
  } satisfies Record<WorkflowAuthoringActionId, () => Promise<ActionCliPresentation>>,
  'providers.connections.enabled.set': loadProviderOutputPresentation,
  'providers.models.list': loadProviderOutputPresentation,
  'providers.models.refresh': loadProviderOutputPresentation,
  'providers.probe': loadProviderOutputPresentation,
  'plugins.install': async () => (await import('./pluginDevLoopPresentation')).PLUGIN_DEV_LOOP_CLI_PRESENTATION,
  'plugins.uninstall': async () => (await import('./pluginDevLoopPresentation')).PLUGIN_DEV_LOOP_CLI_PRESENTATION,
  'plugins.enable': async () => (await import('./pluginDevLoopPresentation')).PLUGIN_DEV_LOOP_CLI_PRESENTATION,
  'plugins.disable': async () => (await import('./pluginDevLoopPresentation')).PLUGIN_DEV_LOOP_CLI_PRESENTATION,
  'plugins.rollback': async () => (await import('./pluginDevLoopPresentation')).PLUGIN_DEV_LOOP_CLI_PRESENTATION,
  'plugins.trust.forget': async () => (await import('./pluginDevLoopPresentation')).PLUGIN_DEV_LOOP_CLI_PRESENTATION,
  'plugins.update_policy.set': async () => (await import('./pluginDevLoopPresentation')).PLUGIN_DEV_LOOP_CLI_PRESENTATION,
  'registries.items.list': async () => (await import('./registryPresentation')).REGISTRY_CLI_PRESENTATION,
  'registries.items.read': async () => (await import('./registryPresentation')).REGISTRY_CLI_PRESENTATION,
  'registries.sources.list': async () => (await import('./registryPresentation')).REGISTRY_CLI_PRESENTATION,
  'registries.sources.create': async () => (await import('./registryPresentation')).REGISTRY_CLI_PRESENTATION,
  'registries.sources.update': async () => (await import('./registryPresentation')).REGISTRY_CLI_PRESENTATION,
  'registries.sources.token.set': async () => (await import('./registryPresentation')).REGISTRY_CLI_PRESENTATION,
  'registries.sources.delete': async () => (await import('./registryPresentation')).REGISTRY_CLI_PRESENTATION,
  'localServices.inventory.list': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.inventory.refresh': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.launcher.snapshot': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.launcher.start': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.launcher.registerPreview': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.launcher.history.clear': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.preview.openOrCreate': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.preview.status': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.preview.revoke': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.publicPreview.create': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.publicPreview.status': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.publicPreview.revoke': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.actions.copyUrl': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.actions.openPreview': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.launcher.openPreview': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.actions.forget': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.actions.stopManaged': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'localServices.actions.restartManaged': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'projects.open': loadProjectOpenPresentation,
  [PROJECT_SETUP_SET_ACTION_ID_V1]: loadProjectSetupPresentation,
  'localServices.actions.terminateDetected': async () => (await import('./localServicesPresentation')).LOCAL_SERVICES_PRESENTATION,
  'projects.execution.output.read': async () => (
    await import('./outputPresentation')
  ).PROJECT_EXECUTION_OUTPUT_READ_PRESENTATION,
  'projects.execution.output.copy': async () => (
    await import('./outputPresentation')
  ).PROJECT_EXECUTION_OUTPUT_COPY_PRESENTATION,
  'session.public_link.create': async () => ({
    describeSuccessDetail: payload => readRecord(payload).updated === true ? null : describePublicLinkEnd(readRecord(payload).expiresAt),
  }),
  'artifact.public_link.create': async () => ({
    describeSuccessDetail: payload => {
      const share = readRecord(readRecord(payload).publicShare);
      return share.audience === 'signed_in' ? null : describePublicLinkEnd(share.expiresAt);
    },
  }),
  'session.list': async () => (
    await import('@/cli/commands/session/sessionListPresentation')
  ).SESSION_LIST_PRESENTATION,
  'action.spec.search': async () => (
    await import('@/cli/commands/actionsPresentation')
  ).ACTION_SPEC_SEARCH_PRESENTATION,
  'action.spec.get': async () => (
    await import('@/cli/commands/actionsPresentation')
  ).ACTION_SPEC_GET_PRESENTATION,
  'session.message.send': async () => (
    await import('@/cli/commands/session/sendPresentation')
  ).SESSION_SEND_PRESENTATION,
  'machines.list': async () => (
    await import('@/cli/commands/machinesPresentation')
  ).MACHINES_LIST_PRESENTATION,
  'session.status.get': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).SESSION_STATUS_PRESENTATION,
  'session.title.set': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).SESSION_SET_TITLE_PRESENTATION,
  'session.permission_mode.set': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).SESSION_SET_PERMISSION_MODE_PRESENTATION,
  'session.model.set': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).SESSION_SET_MODEL_PRESENTATION,
  'session.archive': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).SESSION_ARCHIVE_PRESENTATION,
  'session.unarchive': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).SESSION_UNARCHIVE_PRESENTATION,
  'session.stop': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).SESSION_STOP_PRESENTATION,
  'session.rollback': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).SESSION_ROLLBACK_PRESENTATION,
  'approval.request.decide': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).APPROVAL_DECISION_PRESENTATION,
  wait: async () => (
    await import('./waitPresentation')
  ).WAIT_PRESENTATION,
  'session.wait.idle': async () => (
    await import('@/cli/commands/session/sessionLeafPresentation')
  ).SESSION_WAIT_PRESENTATION,
  'execution.run.list': async () => (
    await import('@/cli/commands/session/run/executionRunPresentation')
  ).EXECUTION_RUN_LIST_PRESENTATION,
  'execution.run.get': async () => (
    await import('@/cli/commands/session/run/executionRunPresentation')
  ).EXECUTION_RUN_GET_PRESENTATION,
  'actions.policy.set': async () => ACTION_POLICY_PRESENTATION,
  'actions.policy.reset': async () => ACTION_POLICY_PRESENTATION,
  'account.delete': async () => (await import('./accountErasureText')).ACCOUNT_DELETE_PRESENTATION,
  'home.accounts.delete': async () => (await import('./accountErasureText')).HOME_ACCOUNT_DELETE_PRESENTATION,
  'execution.run.start': async () => (
    await import('@/cli/commands/session/run/executionRunPresentation')
  ).EXECUTION_RUN_START_PRESENTATION,
  'execution.run.stop': async () => (
    await import('@/cli/commands/session/run/executionRunPresentation')
  ).EXECUTION_RUN_STOP_PRESENTATION,
  'execution.run.wait': async () => (
    await import('@/cli/commands/session/run/executionRunPresentation')
  ).EXECUTION_RUN_WAIT_PRESENTATION,
  'execution.run.stream.start': async () => (
    await import('@/cli/commands/session/run/executionRunPresentation')
  ).EXECUTION_RUN_STREAM_START_PRESENTATION,
  'execution.run.stream.read': async () => (
    await import('@/cli/commands/session/run/executionRunPresentation')
  ).EXECUTION_RUN_STREAM_READ_PRESENTATION,
  'execution.run.stream.cancel': async () => (
    await import('@/cli/commands/session/run/executionRunPresentation')
  ).EXECUTION_RUN_STREAM_CANCEL_PRESENTATION,
  'discussion.list': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_LIST_PRESENTATION,
  'discussion.get': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_DETAILS_PRESENTATION,
  'discussion.read': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_READ_PRESENTATION,
  'discussion.create': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_CREATE_PRESENTATION,
  'doc.comment.reply': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_POST_PRESENTATION,
  'discussion.post': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_POST_PRESENTATION,
  'discussion.reply': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_POST_PRESENTATION,
  'discussion.rename': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_RENAME_PRESENTATION,
  'discussion.archive': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_ARCHIVE_PRESENTATION,
  'discussion.restore': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_RESTORE_PRESENTATION,
  'discussion.read_state.set': async () => (
    await import('@/cli/commands/discussions/discussionPresentation')
  ).DISCUSSION_READ_STATE_PRESENTATION,
};

export function listActionCliPresentationActionIds(): readonly ActionId[] {
  return Object.freeze(Object.keys(PRESENTATION_LOADERS) as ActionId[]);
}

export async function loadActionCliPresentation(
  actionId: ActionId,
): Promise<ActionCliPresentation | null> {
  const loader = PRESENTATION_LOADERS[actionId];
  return loader ? await loader() : null;
}

/**
 * The one CLI demotion of a refused, failed or unknown outcome that an Action
 * returns as successful output. Friendly commands and `actions invoke` both
 * consume it, so neither prints success or exits zero for such a payload.
 */
export async function classifyActionCliResult(actionId: ActionId, payload: unknown): Promise<ActionCliFailure | null> {
  return (await loadActionCliPresentation(actionId))?.classifyResult?.(payload, { actionId }) ?? null;
}

/** Human output only: the Action already ran, so this never changes its result or exit code. */
export async function printActionCliSuccessWarning(actionId: ActionId, payload: unknown): Promise<void> {
  const warning = await (await loadActionCliPresentation(actionId))?.describeSuccessWarning?.(payload);
  if (warning) console.error(`Warning: ${warning}`);
}

export function printActionCliSuccessDetail(presentation: ActionCliPresentation | null, payload: unknown): void {
  const detail = presentation?.describeSuccessDetail?.(payload);
  if (detail) console.error(detail);
}
