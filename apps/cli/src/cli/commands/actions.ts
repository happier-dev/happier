import { MACHINE_STORAGE_CATEGORY_LIST_ACTION_ID } from '@happier-dev/protocol/actions/specs/storageActionIdsV1';
import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import { usesBrowserActionSessionTarget } from '@happier-dev/protocol/actions/actionIdsBrowser';
import { isDeploymentCiStepCommand } from '../actions/discoveryRouting';
import { randomUUID } from 'node:crypto';
import { stripVTControlCharacters } from 'node:util';
import { definitionList, fail, renderHelpPage, sectionTitle } from '@happier-dev/cli-common/output';
import { ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1, ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1, ACTION_INVOKE_ACTION_ID_V1, APPROVAL_REQUEST_DECIDE_ACTION_ID_V1, APPROVAL_REQUEST_GET_ACTION_ID_V1, SECRET_REQUEST_ACTION_ID_V1, type ActionId } from '@happier-dev/protocol/actions/actionIds';
import { loadSignedRootActionSpecAsync } from '@happier-dev/protocol/actions/actionSpecsAsync';
import { isProjectWorkspaceSyncOpenActionV1 } from '@happier-dev/protocol/actions/projectActionIdsV1';
import { readMissingActionSecretInputPaths } from '@happier-dev/protocol/actions/actionInputHintsRuntime';
import { isProviderActionIdV1 } from '@happier-dev/protocol/providers/providerActionIdsV1';
import { formatQualifiedPluginActionId, parseQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/qualifiedActionId';
import { readRecord } from '@happier-dev/protocol/inputs/inputRecords';
import { isSessionBoardReadOrUpsertActionIdV1 } from '@happier-dev/protocol/sessions/board/actionIds';
import type { ActionDefinitionV1, ActionExecuteResult, ActionSpec, SignedRootActionId } from '@happier-dev/protocol';
import { parseActionExecuteFailure, withActionAutomationNoticesV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { PQ_ACCOUNT_FOREIGN_MACHINE, TEAM_PRESET_ENCRYPTED_ACCOUNT_REASON } from '@happier-dev/protocol/sessions/creation/sessionMachineEncryptionAdmission';
import { throwCliActionFailure as throwActionFailure } from './session/shared/cliActionFailureError';
import { ACTION_CLI_PROJECT_TARGET_VALUE_FLAGS, readActionCliExecutionTarget } from '@/cli/actions/executionTarget';
import { finiteActionExitCode, supportsFiniteActionOutcome, readFiniteActionOperationAddress, readFiniteActionOutcome } from '@/cli/actions/finiteOutcome';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { hasSessionMcpContext } from '@/mcp/runtime/sessionMcpLocalContext';
import { readPrivateCliInput, secretCliArgumentError } from '@/cli/actions/privateInput';
import {
  needsSavedSecretsInputPreparation, prepareSavedSecretsCliInput, selectSavedSecretsTypedSchema,
  SavedSecretsInputFailure, SavedSecretsInputReadApproval,
} from '@/cli/actions/adapters/savedSecretsInput';

import type { compileActionCliFields } from '@/cli/actions/compileSingleCommand';
import type { compileActionCliFieldsFromJsonSchema } from '@/cli/actions/fieldCompiler';
import type { ActionCliExecutionDeps } from '@/cli/actions/executeCommand';
import type { LiveDaemonTargetProbe } from '@/session/actions/liveDaemonSignedRootAction';
import {
  ACTION_CLI_HELP_FLAGS,
  ACTION_CLI_JSON_OUTPUT_FLAG,
  ACTION_CLI_MACHINE_ID_FLAG,
  ACTION_CLI_REQUEST_ID_FLAG,
  ACTION_CLI_WHOLE_INPUT_FLAG,
  describeActionCliCommandFlags,
  composeActionCliInput,
  parseActionCliInput,
  requiresTopLevelStringField,
  stripCliOwnedFlags,
} from '@/cli/actions/parseCommandInput';
import { ACTION_CLI_MANAGED_CREATION_REQUEST_ID_FLAG, ACTION_CLI_MANAGED_ID_FLAG, ACTION_CLI_YES_FLAG, sessionPlacementRefusal } from '@/cli/actions/flags';
import type { CommandContext } from '@/cli/commandRegistry';
import { assertCommandArguments, argvBeforeOptionTerminator, readFlagValue, readRawFlagValue } from '@/cli/commands/shared/argvFlags';
import { printJsonEnvelope, wantsJson, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { readStoredCredentials } from '@/persistence';
import { getServerProfile } from '@/server/serverProfiles';
import {
  ACTION_CLI_SERVER_ID_FLAG,
  readActionCliServerId,
  resolveActionCliCredentialTarget,
  type ActionCliFixedServerTarget,
} from '@/cli/actions/actionServerTarget';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

const ACTION_CLI_SOURCE_PATH_FLAG = '--source-path' as const;
const ACTION_CLI_DESTINATION_PATH_FLAG = '--destination-path' as const;
function invokeUsage(supportsWait = false): string {
  const wait = supportsWait ? ' [--wait]' : '';
  return `Usage: happier actions invoke <action-id> [--<field> <value>...] [--input-json <json>] [--request-id <id>] [--server-id <id>] [--machine-id <id>] [--session-id <id>] [--project-directory <path>] [--workspace-ref-id <id>] [--yes]${wait} [--json]`;
}
const INVOKE_WAIT_FLAG = '--wait' as const;
const ACTION_CLI_SESSION_TARGET_FLAG = '--session-id' as const;

function usesSeparateSessionTarget(spec: ActionSpec): boolean {
  return spec.id === SECRET_REQUEST_ACTION_ID_V1
    || usesBrowserActionSessionTarget(spec.id)
    || spec.originalExecution?.sessionReceiver === 'linked_source_machine';
}

/** `--session-id` belongs to the Action when it has that field; otherwise it names the Session to act in. */
function readsSessionTargetFlag(compiled: InvokeCompiledFields): boolean {
  return (compiled.kind === 'local' && usesSeparateSessionTarget(compiled.spec))
    || !describeActionCliCommandFlags({ fields: compiled.fields, positionals: [] }).valueFlags.includes(ACTION_CLI_SESSION_TARGET_FLAG);
}

const INVOKE_COMMON_TRANSPORT_VALUE_FLAGS = [
  ACTION_CLI_MACHINE_ID_FLAG,
  ACTION_CLI_REQUEST_ID_FLAG,
  ACTION_CLI_SERVER_ID_FLAG,
] as const;

/** CLI-owned transport flags; they never become Action input. */
const INVOKE_TRANSPORT_VALUE_FLAGS = [
  ...INVOKE_COMMON_TRANSPORT_VALUE_FLAGS,
  ...ACTION_CLI_PROJECT_TARGET_VALUE_FLAGS,
  ACTION_CLI_MANAGED_ID_FLAG,
  ACTION_CLI_MANAGED_CREATION_REQUEST_ID_FLAG,
  ACTION_CLI_SOURCE_PATH_FLAG,
  ACTION_CLI_DESTINATION_PATH_FLAG,
] as const;

type ActionsDeps = Pick<ActionCliExecutionDeps,
  'readCredentialsFn' | 'readCredentialsForServerIdFn' | 'getServerProfileFn' | 'createExecutorFn'>;
type ActionCommandError = Error & Readonly<{
  expectedFailure?: boolean;
  code?: unknown;
  candidates?: unknown;
}>;
const DEFAULT_DEPS: ActionsDeps = {
  readCredentialsFn: readStoredCredentials,
  readCredentialsForServerIdFn: serverId => readStoredCredentials({ serverId }),
  getServerProfileFn: getServerProfile,
  createExecutorFn: async (params) => (
    await import('@/session/actions/createCliActionExecutorFromCredentials')
  ).createCliActionExecutorFromCredentials(params),
};


function invalidInvokeArguments(message: string, supportsWait = false): never {
  throw Object.assign(new Error(`${message}\n${invokeUsage(supportsWait)}`), { code: 'invalid_arguments' });
}

function hasInvokeOption(args: readonly string[], ...flags: readonly string[]): boolean {
  for (const token of args) {
    if (token === '--') return false;
    if (flags.includes(token)) return true;
  }
  return false;
}

function renameOption(args: readonly string[], from: string, to: string): string[] {
  const end = args.indexOf('--');
  return args.map((token, index) => (end >= 0 && index >= end) || (token !== from && !token.startsWith(`${from}=`))
    ? token : `${to}${token.slice(from.length)}`);
}

type InvokeCompiledFields =
  | Readonly<{
      kind: 'local';
      fields: ReturnType<typeof compileActionCliFieldsFromJsonSchema>;
      actionId: SignedRootActionId;
      spec: ActionSpec;
      callerSchema: ReturnType<typeof compileActionCliFields>['callerSchema'];
      wholeInputSchema: ReturnType<typeof compileActionCliFields>['wholeInputSchema'];
      bindInput?: ReturnType<typeof compileActionCliFields>['bindInput'];
    }>
  | Readonly<{
      kind: 'definition';
      fields: ReturnType<typeof compileActionCliFieldsFromJsonSchema>;
    }>;

function readInvokeArgumentPolicy(compiled: InvokeCompiledFields) {
  const supportsWait = compiled.kind === 'local' && supportsFiniteActionOutcome(compiled.spec);
  const privateInput = compiled.kind === 'local' ? readPrivateCliInput(compiled.spec) : null;
  const privateFlags = privateInput?.optionalReadFlag ? [privateInput.optionalReadFlag] : [];
  return {
    supportsWait,
    privateFlags,
    booleanFlags: [ACTION_CLI_YES_FLAG, ...(supportsWait ? [INVOKE_WAIT_FLAG] : [])],
    valueFlags: [
      ...INVOKE_TRANSPORT_VALUE_FLAGS,
      ...(readsSessionTargetFlag(compiled) ? [ACTION_CLI_SESSION_TARGET_FLAG] : []),
    ],
  };
}

/**
 * The generic invocation reads ordinary fields of the selected Action through
 * the same compiled descriptor a friendly command uses, so an Action's flags,
 * coercion and duplicate-source rules do not depend on whether it happens to own
 * a dedicated command path. Whole-input JSON stays available for nested values.
 * A discovered contributed definition supplies only canonical data fields: it
 * never receives a host-executable input binder.
 */
export function resolveInvokeActionInput(
  args: readonly string[],
  compiled: InvokeCompiledFields,
  options: Readonly<{ deferTransportServerId?: boolean }> = {},
): unknown {
  const target = { fields: compiled.fields, positionals: [] as const };
  const flags = describeActionCliCommandFlags(target);
  const { supportsWait, privateFlags, booleanFlags, valueFlags } = readInvokeArgumentPolicy(compiled);
  const stripped = stripCliOwnedFlags(args.slice(1), { booleanFlags, valueFlags });
  const secretTokens = stripped.slice(1);
  const secretError = compiled.kind === 'local' ? secretCliArgumentError(compiled.spec, target, secretTokens) : null;
  if (secretError) invalidInvokeArguments(secretError, supportsWait);
  const tokens = stripCliOwnedFlags(secretTokens, { booleanFlags: privateFlags, valueFlags: [] });
  // Unknown flags, missing values and surplus positionals fail here, before any
  // credential read or executor construction.
  assertCommandArguments(args, {
    usage: invokeUsage(supportsWait),
    startIndex: 1,
    booleanFlags: [ACTION_CLI_JSON_OUTPUT_FLAG, ...booleanFlags, ...privateFlags, ...flags.booleanFlags],
    valueFlags: [...valueFlags, ACTION_CLI_WHOLE_INPUT_FLAG, ...flags.valueFlags],
    literalValueFlags: [ACTION_CLI_SOURCE_PATH_FLAG, ACTION_CLI_DESTINATION_PATH_FLAG],
    maxPositionals: 1,
  });
  // The exact Action id is the first positional after `invoke`. Removing that
  // exact slot, rather than searching by value, preserves a field value that
  // happens to equal the Action id.
  const parsed = parseActionCliInput(target, tokens);
  if (!parsed.ok) invalidInvokeArguments(parsed.message, supportsWait);
  if (compiled.kind === 'local') {
    const serverIdSuppliedInInput = (parsed.canonicalBase !== null && Object.prototype.hasOwnProperty.call(parsed.canonicalBase, 'serverId'))
      || Object.prototype.hasOwnProperty.call(parsed.callerOverlay, 'serverId');
    const deferServerId = options.deferTransportServerId === true
      && !serverIdSuppliedInInput
      && requiresTopLevelStringField(compiled.spec.inputSchema, 'serverId')
      && (!compiled.spec.cli?.inputSchema || requiresTopLevelStringField(compiled.callerSchema, 'serverId'));
    const baseCanonical = selectSavedSecretsTypedSchema({ actionId: compiled.actionId, parsed,
      inputSchema: compiled.spec.inputSchema, callerSchema: compiled.callerSchema }) ?? compiled.spec.inputSchema;
    const composed = composeActionCliInput({
      parsed,
      canonicalSchema: baseCanonical,
      wholeInputSchema: compiled.wholeInputSchema,
      callerSchema: compiled.callerSchema,
      deferServerId,
      bindInput: compiled.bindInput,
      secretInput: compiled.spec,
      context: {
        actionId: compiled.actionId,
        invocationId: randomUUID(),
        output: wantsJson(args) ? 'json' : 'human',
      },
    });
    if (!composed.ok) throwActionFailure({ ok: false,
      errorCode: composed.code,
      error: `${composed.message}\n${invokeUsage(supportsWait)}`, ...(composed.details === undefined ? {} : { details: composed.details }) });
    return composed.input;
  }
  // A discovered definition publishes canonical top-level data fields only and
  // has no caller binder that could rename one, so `parseActionCliInput` has
  // already refused a field supplied by both `--input-json` and a friendly
  // flag. Composition here is therefore a merge of two disjoint sources, and
  // the published schema itself stays the executor's to validate.
  return Object.freeze({ ...(parsed.canonicalBase ?? {}), ...parsed.callerOverlay });
}

async function compileLocalInvokeFields(
  spec: ActionSpec & { id: SignedRootActionId },
): Promise<InvokeCompiledFields> {
  const { compileActionCliFields } = await import('@/cli/actions/compileSingleCommand');
  const compiled = compileActionCliFields(spec, {
    reservedFlags: [
      ...INVOKE_TRANSPORT_VALUE_FLAGS,
      ACTION_CLI_YES_FLAG,
      ...(supportsFiniteActionOutcome(spec) ? [INVOKE_WAIT_FLAG] : []),
    ],
  });
  return { kind: 'local', ...compiled, actionId: spec.id, spec };
}

async function compileDiscoveredActionFields(definition: ActionDefinitionV1): Promise<InvokeCompiledFields> {
  const { compileActionCliFieldsFromJsonSchema } = await import('@/cli/actions/fieldCompiler');
  return Object.freeze({
    kind: 'definition',
    fields: compileActionCliFieldsFromJsonSchema({
      jsonSchema: definition.inputSchema,
      hints: definition.inputHints ?? undefined,
      reservedFlags: [...INVOKE_TRANSPORT_VALUE_FLAGS, ACTION_CLI_YES_FLAG],
    }),
  });
}

/** Best-effort discovery for a contributed Action; invocation retains typed errors. */
export async function resolveActionDefinitionForCliCompletion(
  actionId: string,
  argv: readonly string[],
  overrides: Partial<ActionsDeps> = {},
): Promise<ActionDefinitionV1 | null> {
  try {
    const deps = { ...DEFAULT_DEPS, ...overrides };
    if (!parseQualifiedPluginActionId(actionId)) return null;
    const requestedServerId = readActionCliServerId(argv, true);
    const { credentials, fixedServer, serverIdentityId } = await resolveActionCliCredentialTarget({ requestedServerId, deps });
    if (!credentials) return null;
    const executorOptions = { credentials, externalActionClient: true as const,
      ...(serverIdentityId ? { serverIdentityId } : {}) };
    const executor = await deps.createExecutorFn(fixedServer
      ? { ...executorOptions, ...fixedServer }
      : executorOptions);
    const { readCompleteActionSpecV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
    return await readCompleteActionSpecV1({ actionId,
      read: async input => unwrapOuterActionResult(await executor.execute(
        'action.spec.get',
        input,
        { ...actionContext(), ...(fixedServer ? { serverId: fixedServer.serverId } : {}),
          ...(serverIdentityId ? { serverIdentityId } : {}) },
      )),
    });
  } catch {
    return null;
  }
}

export async function resolveInvokeCompletionTarget(
  actionId: string,
  argv: readonly string[],
  resolveDefinition: (actionId: string, argv: readonly string[]) => Promise<ActionDefinitionV1 | null>,
) {
  const spec = await loadSignedRootActionSpecAsync(actionId);
  const definition = spec ? null : await resolveDefinition(actionId, argv);
  const compiled = spec ? await compileLocalInvokeFields(spec) : definition ? await compileDiscoveredActionFields(definition) : null;
  if (!compiled) return null;
  const { privateFlags, booleanFlags, valueFlags } = readInvokeArgumentPolicy(compiled);
  return {
    actionId: definition?.id ?? actionId,
    target: { fields: compiled.fields, positionals: [] as const },
    cliOwnedFlags: { booleanFlags: [...booleanFlags, ...privateFlags], valueFlags },
    transportFlags: INVOKE_COMMON_TRANSPORT_VALUE_FLAGS,
  };
}

async function renderInvokeDefinitionHelp(definition: ActionDefinitionV1, compiled: InvokeCompiledFields): Promise<void> {
  const { buildActionCliInvokeHelpModel, renderActionCliHelpModel } = await import('@/cli/actions/commandHelp');
  console.log(renderActionCliHelpModel(buildActionCliInvokeHelpModel({
    actionId: definition.id,
    definition,
    fields: compiled.fields,
    ...(compiled.kind === 'local' ? { spec: compiled.spec, supportsWait: supportsFiniteActionOutcome(compiled.spec) } : {}),
  })));
}

async function renderMissingInvokeDefinitionHelp(actionId: string): Promise<void> {
  const { buildActionCliInvokeHelpModel, renderActionCliHelpModel } = await import('@/cli/actions/commandHelp');
  console.log(renderActionCliHelpModel(buildActionCliInvokeHelpModel({
    actionId,
    fields: Object.freeze([]),
  })));
}

function emitLegacyJsonOnlyDiagnostic(actionId: string): void {
  console.error(
    `Warning: ${actionId} is using the legacy JSON-only Action adapter because this runtime cannot publish Action definitions. Use --input-json or update the runtime for field flags and generated help.`,
  );
}

function actionContext(signal?: AbortSignal) {
  return {
    surface: 'cli' as const,
    ...(signal ? { signal } : {}),
  };
}

function unwrapOuterActionResult(result: ActionExecuteResult): unknown {
  if (!result.ok) throwActionFailure(result);
  return result.result;
}

async function execute(
  args: string[],
  deps: ActionsDeps,
  onHomeResolved: (home: ActionCliFixedServerTarget | null) => void,
  signal?: AbortSignal,
  requestId?: string,
): Promise<void> {
  const subcommand = args[0];
  const sessionMcp = hasSessionMcpContext();
  if (
    !subcommand
    || subcommand === 'help'
    || ACTION_CLI_HELP_FLAGS.includes(subcommand as typeof ACTION_CLI_HELP_FLAGS[number])
  ) { (await import('../actions/discoveryHelp')).showHelp(); return; }
  if (isDeploymentCiStepCommand(['actions', ...args])) {
    if (sessionMcp) throwActionFailure({ ok: false, errorCode: 'client_required',
      error: 'Generate a deployment CI step from a person CLI outside the Session.' });
    const usage = 'Usage: happier actions get deployments.deploy --github-actions --environment <id> --server-id <id>';
    assertCommandArguments(args, { usage, startIndex: 1, booleanFlags: ['--github-actions', '--json'],
      valueFlags: ['--environment', ACTION_CLI_SERVER_ID_FLAG], maxPositionals: 1 });
    if (args[1] !== 'deployments.deploy') invalidInvokeArguments(usage);
    const environmentId = readRawFlagValue(args, '--environment');
    const requestedServerId = readActionCliServerId(args, true);
    if (!environmentId || !requestedServerId) invalidInvokeArguments(usage);
    const { credentials, fixedServer, serverIdentityId, canonicalServerUrl } = await resolveActionCliCredentialTarget({
      requestedServerId, requireServerIdentityId: true, signal, deps,
    });
    onHomeResolved(fixedServer);
    if (!fixedServer || !serverIdentityId || !canonicalServerUrl) throw Object.assign(new Error('The selected Home identity is unavailable.'), {
      code: 'server_identity_unavailable',
    });
    if (!credentials) throwActionFailure({ ok: false, errorCode: 'not_authenticated', error: 'Sign in before generating a deployment step.' });
    const { createConnectedServiceCredentialApi } = await import('@/api/client/connectedServiceCredentialApi');
    const mode = await runWithServerHttpBaseUrl(fixedServer, () =>
      createConnectedServiceCredentialApi(credentials).getAccountEncryptionMode({ usage: 'fresh-authority', signal, throwOnTransportError: true }));
    // The emitted step runs this binary's in-process SDK, which seals an
    // encryption-capable HAPPIER_TOKEN for an end-to-end encrypted Account.
    if (mode !== 'plain' && mode !== 'e2ee') throwActionFailure({ ok: false, errorCode: 'client_required',
      error: 'Account encryption mode could not be verified for this Home.' });
    const executor = await deps.createExecutorFn({ credentials, ...fixedServer, serverIdentityId,
      readCredentials: () => deps.readCredentialsForServerIdFn(fixedServer.serverId), externalActionClient: true });
    const context = { ...actionContext(signal), serverId: fixedServer.serverId, serverIdentityId };
    const [{ createCredentialedAccountArtifactStore }, { readDeploymentEnvironmentForHost }, { renderDeploymentGithubActionsStep }, { DeploymentEnvironmentGetResultV1Schema }] = await Promise.all([
      import('@/api/artifacts/accountArtifactStore'), import('@/deployments/readEnvironmentForHost'), import('@/cli/actions/deploymentCiStep'),
      import('@happier-dev/protocol/deployments/deploymentActionsV1'),
    ]);
    const artifacts = createCredentialedAccountArtifactStore(credentials);
    const detail = await readDeploymentEnvironmentForHost({ environmentId, context }, {
      readMetadata: async () => {
        const value = DeploymentEnvironmentGetResultV1Schema.parse(unwrapOuterActionResult(await executor.execute(
          'deployments.environments.get', { serverId: serverIdentityId, environmentId }, context)));
        if (!value.ok) throwActionFailure({ ok: false, errorCode: value.error, error: value.error });
        if (value.environment.serverId !== serverIdentityId) throwActionFailure({ ok: false,
          errorCode: 'deployment_access_denied', error: 'deployment_access_denied' });
        return value;
      },
      open: async artifactId => runWithServerHttpBaseUrl(fixedServer, () => artifacts.read(artifactId, {
        signal, prepareRecipients: false, includeSharedAudience: false,
      })),
      assertCurrent: async () => {
        signal?.throwIfAborted();
        if ((await deps.readCredentialsForServerIdFn(fixedServer.serverId))?.token !== credentials.token) {
          throwActionFailure({ ok: false, errorCode: 'action_account_scope_changed', error: 'action_account_scope_changed' });
        }
      },
    });
    if (detail.content.definition.kind !== 'repository') throwActionFailure({ ok: false,
      errorCode: 'needs_repository', error: 'A SHA helper requires a repository deployment definition.' });
    console.log(renderDeploymentGithubActionsStep({ serverIdentityId, serverApiUrl: canonicalServerUrl, environmentId }));
    return;
  }
  const json = wantsJson(args);
  if (subcommand !== 'invoke') throw Object.assign(new Error(`Unknown actions subcommand: ${subcommand}\n${invokeUsage()}`), { code: 'unknown_subcommand' });
  const requested = args[1];
  if (!requested || requested.startsWith('-')) throw Object.assign(new Error(invokeUsage()), { code: 'invalid_arguments' });

  // The invoked Action, its request identity and its input are resolved before
  // authentication so an argument defect never constructs an executor.
  const { ExternalActionRequestIdV1Schema } = await import('@happier-dev/protocol/actions/externalActionRequestId');
  if (!requestId || !ExternalActionRequestIdV1Schema.safeParse(requestId).success) {
    throw Object.assign(new Error('Invalid --request-id.'), { code: 'invalid_arguments' });
  }
  const contributed = parseQualifiedPluginActionId(requested);
  const spec = contributed ? undefined : await loadSignedRootActionSpecAsync(requested);
  if (!contributed && !spec) throw Object.assign(new Error(`Unknown Action id: ${requested}`), { code: 'invalid_arguments' });
  const supportsWait = supportsFiniteActionOutcome(spec);
  const wait = supportsWait && hasInvokeOption(args, INVOKE_WAIT_FLAG);
  const localInvocation = spec ? {
    spec,
    invokeFields: await compileLocalInvokeFields(spec),
    actionId: spec.id,
    requiresServerId: spec.cli?.requiresServerId === true,
  } : null;
  if (localInvocation && hasInvokeOption(args, ...ACTION_CLI_HELP_FLAGS)) {
    const { actionSpecToActionDefinitionV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
    await renderInvokeDefinitionHelp(actionSpecToActionDefinitionV1(localInvocation.spec, { surface: 'cli' }), localInvocation.invokeFields);
    return;
  }
  // Where a Session's command runs is settled, so a typed computer is the one the Action names, as in its own command.
  const machineField = sessionMcp ? localInvocation?.invokeFields.fields.find(field => field.path === 'machineId') : undefined;
  if (machineField) args = renameOption(args, ACTION_CLI_MACHINE_ID_FLAG, machineField.flag);
  let localInput = localInvocation
    ? resolveInvokeActionInput(args, localInvocation.invokeFields, { deferTransportServerId: !sessionMcp })
    : undefined;

  const localPath = async (flag: string) => {
    const options = argvBeforeOptionTerminator(args);
    const occurrences = options.filter(value => value === flag || value.startsWith(`${flag}=`));
    if (occurrences.length > 1) invalidInvokeArguments(`Provide ${flag} once.`, supportsWait);
    const value = readRawFlagValue(options, flag);
    if (value === null) return null;
    const { expandHomeDirPath } = await import('@/utils/path/expandHomeDirPath');
    return expandHomeDirPath(value);
  };
  const sourcePath = await localPath(ACTION_CLI_SOURCE_PATH_FLAG);
  const destinationPath = await localPath(ACTION_CLI_DESTINATION_PATH_FLAG);
  const isUpload = localInvocation?.actionId === 'daemon.filesystem.upload';
  const isDownload = localInvocation?.actionId === 'daemon.filesystem.download';
  if (sourcePath !== null && !isUpload) invalidInvokeArguments(`${ACTION_CLI_SOURCE_PATH_FLAG} is only valid for filesystem upload.`, supportsWait);
  if (destinationPath !== null && !isDownload) invalidInvokeArguments(`${ACTION_CLI_DESTINATION_PATH_FLAG} is only valid for filesystem download.`, supportsWait);
  if (isUpload && !sourcePath) invalidInvokeArguments(`${ACTION_CLI_SOURCE_PATH_FLAG} is required for filesystem upload.`, supportsWait);
  if (isDownload && !destinationPath) invalidInvokeArguments(`${ACTION_CLI_DESTINATION_PATH_FLAG} is required for filesystem download.`, supportsWait);
  if ((isUpload || isDownload) && !readFlagValue(args, ACTION_CLI_MACHINE_ID_FLAG)) invalidInvokeArguments(`${ACTION_CLI_MACHINE_ID_FLAG} is required for filesystem transfer.`, supportsWait);

  const requestedServerId = readActionCliServerId(args, true);
  let sessionTargetFlag = localInvocation !== null && readsSessionTargetFlag(localInvocation.invokeFields);
  const placementFlag = sessionMcp ? [ACTION_CLI_SESSION_TARGET_FLAG, ...INVOKE_TRANSPORT_VALUE_FLAGS].find(flag =>
    flag !== ACTION_CLI_REQUEST_ID_FLAG
    && (flag !== ACTION_CLI_SESSION_TARGET_FLAG || !localInvocation || sessionTargetFlag)
    && readRawFlagValue(args, flag) !== null) : undefined;
  if (placementFlag) invalidInvokeArguments(sessionPlacementRefusal(placementFlag));
  if ((isUpload || isDownload) && requestedServerId === null) invalidInvokeArguments(`${ACTION_CLI_SERVER_ID_FLAG} is required for filesystem transfer.`, supportsWait);
  if (!sessionMcp && localInvocation?.requiresServerId && requestedServerId === null) {
    throw Object.assign(
      new Error(`Option ${ACTION_CLI_SERVER_ID_FLAG} is required for this Home-scoped Action.`),
      { code: 'invalid_arguments' },
    );
  }
  const { credentials, fixedServer, currentServer, serverIdentityId } = sessionMcp
    ? { credentials: null, fixedServer: null, currentServer: undefined, serverIdentityId: undefined }
    : await resolveActionCliCredentialTarget({
    requestedServerId,
    requireServerIdentityId: localInvocation?.requiresServerId === true,
    signal,
    deps,
  });
  onHomeResolved(fixedServer);
  if ((isUpload || isDownload) && !fixedServer) invalidInvokeArguments(`${ACTION_CLI_SERVER_ID_FLAG} is required for filesystem transfer.`, supportsWait);
  if (!sessionMcp && !credentials) throw Object.assign(new Error(`Not authenticated. Run "${readCliToolName()} auth login" first.`), { code: 'not_authenticated' });
  if (
    !sessionMcp
    && localInvocation
    && localInput
    && typeof localInput === 'object'
    && !Array.isArray(localInput)
    && !Object.prototype.hasOwnProperty.call(localInput, 'serverId')
    && requiresTopLevelStringField(localInvocation.spec.inputSchema, 'serverId')
  ) {
    const resolvedServerId = serverIdentityId
      ?? fixedServer?.serverId
      ?? (await import('@/configuration')).configuration.activeServerId;
    const bound = { ...(localInput as Readonly<Record<string, unknown>>), serverId: resolvedServerId };
    const deferSecretCheck = needsSavedSecretsInputPreparation(localInvocation.actionId)
      || readMissingActionSecretInputPaths(localInvocation.spec, bound).length > 0;
    if (deferSecretCheck) {
      localInput = Object.freeze(bound);
    } else {
      const validated = localInvocation.spec.inputSchema.safeParse(bound);
      if (!validated.success) invalidInvokeArguments('Invalid Action input after resolving Home serverId.', supportsWait);
      localInput = Object.freeze(validated.data as Record<string, unknown>);
    }
  }
  const machineId = readFlagValue(args, ACTION_CLI_MACHINE_ID_FLAG) ?? undefined;
  const managedId = readRawFlagValue(args, ACTION_CLI_MANAGED_ID_FLAG);
  const managedCreationRequestId = readRawFlagValue(args, ACTION_CLI_MANAGED_CREATION_REQUEST_ID_FLAG);
  const managedSelection = managedId !== null ? { managedId }
    : managedCreationRequestId !== null ? { creationRequestId: managedCreationRequestId } : null;
  const executionTarget = readActionCliExecutionTarget(args, machineId);
  if (managedSelection && (managedId === '' || managedCreationRequestId === ''
    || (managedId !== null && managedCreationRequestId !== null)
    || localInvocation?.actionId !== 'session.spawn_new' || machineId || executionTarget)) {
    invalidInvokeArguments('Provide one managed computer selector with a Session start and no other computer selection.', supportsWait);
  }
  const isSecretRequest = localInvocation?.actionId === SECRET_REQUEST_ACTION_ID_V1;
  const separateSessionTarget = localInvocation && usesSeparateSessionTarget(localInvocation.spec);
  if (localInvocation && usesBrowserActionSessionTarget(localInvocation.actionId)
      && executionTarget && readFlagValue(args, ACTION_CLI_SESSION_TARGET_FLAG) !== null) {
    invalidInvokeArguments('Choose one Browser Action target: --session-id or another explicit target.', supportsWait);
  }
  if (localInvocation && executionTarget?.kind === 'machine' && isProviderActionIdV1(localInvocation.actionId)) {
    const { bindProviderActionMachineV1 } = await import('@happier-dev/protocol/providers/providerActionsV1');
    const bound = bindProviderActionMachineV1(localInvocation.actionId, localInput, executionTarget.machineId);
    if (!bound.ok) throwActionFailure(bound);
    localInput = bound.input;
  }
  let invocationInput = wait && localInvocation?.actionId === 'action.operations.get'
    ? { ...(localInput as Readonly<Record<string, unknown>>), waitForTerminal: true } : localInput;
  let approvalInput: unknown = invocationInput;
  const readCredentials = fixedServer ? () => deps.readCredentialsForServerIdFn(fixedServer.serverId) : deps.readCredentialsFn;
  if (contributed && credentials && deps.createExecutorFn === DEFAULT_DEPS.createExecutorFn) {
    const { prepareCliPluginActionDiscovery } = await import('@/session/actions/prepareCliPluginActionDiscovery');
    const refusal = await prepareCliPluginActionDiscovery({ action: contributed, requestId,
      credentials, readCredentials, signal, fixedServer });
    if (refusal) unwrapOuterActionResult(refusal);
  }
  const irreversible = localInvocation?.spec.irreversible === true;
  const answersHere = irreversible && credentials
    && (await import('@/cli/actions/ownTerminalAnswer')).answersOwnTerminalQuestion(localInvocation.spec, credentials.token);
  const approve = hasInvokeOption(args, ACTION_CLI_YES_FLAG) && (!irreversible || Boolean(answersHere));
  const onApprovalRequested = credentials && !isSecretRequest
    ? (await import('@/cli/actions/createCliActionApprovalPresenter')).createCliActionApprovalPresenter({
        actionId: requested, json, envelopeKind: 'actions_invoke', approve,
        credentialToken: credentials.token,
        getInput: () => approvalInput,
        readTargetName: async (reference): Promise<string | undefined> => await (await import('@/cli/actions/ownTerminalAnswer')).readApprovalTargetName(reference, async (actionId, listInput) => {
          const options = { credentials, readCredentials, externalActionClient: true as const, refuseUnansweredAsk: true as const,
            ...(serverIdentityId ? { serverIdentityId } : {}) };
          return await (await deps.createExecutorFn(fixedServer ? { ...options, ...fixedServer } : options))
            .execute(actionId, listInput, { ...actionContext(signal), actionRequestId: randomUUID(),
              ...(fixedServer ? { serverId: fixedServer.serverId } : {}), ...(serverIdentityId ? { serverIdentityId } : {}) });
        }),
      })
    : undefined;
  let certificatePorts: Awaited<ReturnType<typeof import('@/cli/actions/adapters/certificateIdentity').createCliCertificateIdentityPorts>> | undefined;
  if (!sessionMcp && !executionTarget && !machineId && credentials
      && (localInvocation?.actionId === ACCOUNT_IDENTITY_CONNECT_ACTION_ID_V1 || localInvocation?.actionId === ACCOUNT_IDENTITY_DISCONNECT_ACTION_ID_V1)) {
    const { hasStoredSessionCredentialProvenance } = await import('@/persistence');
    const { isInteractiveTerminal } = await import('@/terminal/prompts/promptInput');
    if (hasStoredSessionCredentialProvenance(credentials)) {
      const { configuration } = await import('@/configuration');
      const { resolveServerHttpBaseUrl } = await import('@/api/client/serverHttpBaseUrl');
      const serverId = fixedServer?.serverId ?? configuration.activeServerId;
      const ordinaryEndpoint = fixedServer?.serverApiUrl ?? resolveServerHttpBaseUrl();
      const { createCliCertificateIdentityPorts } = await import('@/cli/actions/adapters/certificateIdentity');
      certificatePorts = createCliCertificateIdentityPorts({
        credentials, readCredentials, serverId, serverIdentityId, ordinaryEndpoint, approve, canAsk: isInteractiveTerminal(),
        isCurrentTarget: () => fixedServer !== null || (
          configuration.activeServerId === serverId && resolveServerHttpBaseUrl() === ordinaryEndpoint
        ),
      });
    }
  }
  const useExternalActionClient = !localInvocation || executionTarget !== undefined
    || !isSessionBoardReadOrUpsertActionIdV1(localInvocation.actionId);
  const executorOptions = credentials ? {
    credentials,
    ...(answersHere && !approve && !(await import('@/terminal/prompts/promptInput')).isInteractiveTerminal('stderr') ? { refuseUnansweredAsk: true as const } : {}),
    ...(serverIdentityId ? { serverIdentityId } : {}),
    readCredentials,
    ...(useExternalActionClient ? { externalActionClient: true as const } : {}),
    ...certificatePorts,
    ...(onApprovalRequested ? { onApprovalRequested } : {}),
    ...(machineId ? { machineId } : {}),
  } : null;
  let liveDaemonTargetProbe: LiveDaemonTargetProbe | undefined;
  let executorPromise: Promise<Awaited<ReturnType<ActionsDeps['createExecutorFn']>> | null> | null = null;
  const ensureExecutor = () => {
    if (!executorOptions) return Promise.resolve(null);
    const baseOptions = liveDaemonTargetProbe
      ? { ...executorOptions, initialLiveDaemonTargetProbe: liveDaemonTargetProbe }
      : executorOptions;
    executorPromise ??= Promise.resolve(deps.createExecutorFn(fixedServer
      ? { ...baseOptions, ...fixedServer }
      : baseOptions));
    return executorPromise;
  };
  const useLiveDaemonFastPath = useExternalActionClient && !sessionMcp
    && !certificatePorts
    && !contributed
    && !isUpload
    && !isDownload
    && Boolean(localInvocation && credentials)
    && deps.createExecutorFn === DEFAULT_DEPS.createExecutorFn;
  if (!useLiveDaemonFastPath && executorOptions) {
    await ensureExecutor();
  }
  const executeAction = async (
    actionId: ActionId,
    input: unknown,
    actionOptions: Readonly<Record<string, unknown>>,
  ): Promise<ActionExecuteResult> => {
    const resolvedExecutor = await ensureExecutor();
    if (resolvedExecutor) return await resolvedExecutor.execute(actionId, input, actionOptions);
    const { executeSessionMcpAction } = await import('./toolsSessionMcp');
    return await executeSessionMcpAction(actionId, input, actionOptions);
  };
  const context = { ...actionContext(signal),
    ...(fixedServer ? { serverId: fixedServer.serverId } : {}),
    ...(serverIdentityId ? { serverIdentityId } : {}) };
  const selectedHome = fixedServer ?? currentServer;
  if (localInvocation?.actionId === 'session.spawn_new' && credentials && selectedHome && !executionTarget
    && !hasInvokeOption(args, ACTION_CLI_SESSION_TARGET_FLAG)) {
    const { handleTeamPresetSessionStart } = await import('@/cli/actions/adapters/teamPresetSessionStart');
    const handled = await handleTeamPresetSessionStart({
      credentials, home: selectedHome, serverIdentityId, signal, requestId, managedSelection, json,
      explicitHome: requestedServerId !== null, input: localInput, getServerProfile: deps.getServerProfileFn,
      executeAcquire: async (actionId, input, homeId) => {
        const { createCliActionApprovalPresenter } = await import('@/cli/actions/createCliActionApprovalPresenter');
        const executor = await deps.createExecutorFn({
          ...selectedHome, credentials, readCredentials, externalActionClient: true, serverIdentityId: homeId,
          onApprovalRequested: createCliActionApprovalPresenter({
            actionId, json, envelopeKind: 'actions_invoke', approve,
            credentialToken: credentials.token, getInput: () => input,
          }),
        });
        return await executor.execute(actionId, input, { ...context, serverId: selectedHome.serverId,
          serverIdentityId: homeId, actionRequestId: requestId });
      },
    });
    if (handled === true) return;
    if (handled) invocationInput = handled.input;
    else if (managedSelection) invalidInvokeArguments('Run the Session start command printed when requesting the computer.', supportsWait);
  } else if (managedSelection) {
    invalidInvokeArguments('Run the Session start command printed when requesting the computer.', supportsWait);
  }
  let invocation: Readonly<{ actionId: SignedRootActionId; input: unknown; requestId: string }>;
  if (contributed) {
    const discoveryContext = { ...context, actionRequestId: requestId };
    const discovery = await executeAction(
      'action.spec.get',
      { id: requested, includeOutputSchema: false },
      discoveryContext,
    );
    let compiled: InvokeCompiledFields;
    let input: unknown;
    if (!discovery.ok && discovery.errorCode === 'unsupported_action') {
      emitLegacyJsonOnlyDiagnostic(requested);
      if (hasInvokeOption(args, ...ACTION_CLI_HELP_FLAGS)) {
        await renderMissingInvokeDefinitionHelp(requested);
        return;
      }
      compiled = Object.freeze({ kind: 'definition', fields: Object.freeze([]) });
      input = resolveInvokeActionInput(args, compiled);
    } else if (!discovery.ok && discovery.errorCode === 'access_denied'
      && discovery.failureCause?.phase === 'dispatch.machine_selection'
      && machineId && !hasInvokeOption(args, ...ACTION_CLI_HELP_FLAGS)) {
      // Link-only Guests have no Machine share on the custodian host, so action.spec.get stays
      // denied (no Machine/plugin-catalog oracle). Only canonical deployment Link-read carrier
      // actions fall through directly to action.invoke for Home mint + Link grant admission.
      const { projectDeploymentReadAdmissionV1 } =
        await import('@happier-dev/protocol/deployments/deploymentReadAdmissionV1');
      compiled = Object.freeze({ kind: 'definition', fields: Object.freeze([]) });
      const candidateInput = resolveInvokeActionInput(args, compiled);
      const admission = projectDeploymentReadAdmissionV1('action.invoke', {
        action: contributed,
        input: candidateInput,
      });
      if (admission !== undefined && ('databaseTarget' in admission || 'databaseEnvironment' in admission)) {
        input = candidateInput;
      } else {
        unwrapOuterActionResult(discovery);
        return;
      }
    } else {
      const { readCompleteActionSpecV1 } = await import('@happier-dev/protocol/actions/actionCatalog');
      const definition = await readCompleteActionSpecV1({ actionId: requested, includeOutputSchema: false, ...(signal ? { signal } : {}),
        read: async input => unwrapOuterActionResult(input.schemaPath === undefined
          ? discovery
          : await executeAction('action.spec.get', input, discoveryContext)),
      });
      compiled = await compileDiscoveredActionFields(definition);
      if (hasInvokeOption(args, ...ACTION_CLI_HELP_FLAGS)) {
        await renderInvokeDefinitionHelp(definition, compiled);
        return;
      }
      input = resolveInvokeActionInput(args, compiled);
      if (!input || typeof input !== 'object' || Array.isArray(input)) invalidInvokeArguments('Action input must be an object.', supportsWait);
      input = await prepareSavedSecretsCliInput({ actionId: requested,
        input: input as Readonly<Record<string, unknown>>, secretInput: definition, signal,
        execute: (actionId, readInput) => executeAction(actionId, readInput, { ...context, actionRequestId: randomUUID() }),
      });
    }
    sessionTargetFlag = readsSessionTargetFlag(compiled);
    invocation = {
      actionId: 'action.invoke',
      input: { action: contributed, input },
      requestId,
    };
  } else {
    invocation = { actionId: localInvocation!.actionId, input: invocationInput, requestId };
  }
  let resolvedInput = invocation.input;
  const privateInput = localInvocation ? readPrivateCliInput(localInvocation.spec) : null;
  const optionalSecretPath = privateInput?.optionalReadFlag && hasInvokeOption(args, privateInput.optionalReadFlag)
    ? privateInput.paths[0] : undefined;
  if (localInvocation && !isSecretRequest && (optionalSecretPath || needsSavedSecretsInputPreparation(invocation.actionId)
    || readMissingActionSecretInputPaths(localInvocation.spec, resolvedInput).length > 0)) {
    if (!resolvedInput || typeof resolvedInput !== 'object' || Array.isArray(resolvedInput)) invalidInvokeArguments('Action input must be an object.', supportsWait);
    try {
      resolvedInput = await prepareSavedSecretsCliInput({ actionId: invocation.actionId,
        input: resolvedInput as Readonly<Record<string, unknown>>, signal,
        secretInput: localInvocation.spec, sessionContext: sessionMcp, optionalSecretPath,
        execute: (actionId, input) => executeAction(actionId, input, { ...context, actionRequestId: randomUUID() }),
      });
    } catch (error) {
      if (error instanceof SavedSecretsInputReadApproval) {
        const { tryHandleApprovalRequestCreated } = await import('@/cli/commands/session/shared/tryHandleApprovalRequestCreated');
        await tryHandleApprovalRequestCreated({ envelopeKind: 'actions_invoke', json, result: error.result });
        return;
      }
      throw error;
    }
    const validated = localInvocation.spec.inputSchema.safeParse(resolvedInput);
    if (!validated.success) invalidInvokeArguments('Invalid prepared Action input.', supportsWait);
    resolvedInput = validated.data;
  }
  let defaultSessionId: string | null = null;
  let hadSessionTargetCandidate = false;
  if (executorOptions && resolvedInput && typeof resolvedInput === 'object' && !Array.isArray(resolvedInput)) {
    const namedSessionId = sessionTargetFlag ? readFlagValue(argvBeforeOptionTerminator(args), ACTION_CLI_SESSION_TARGET_FLAG) : null;
    // A contributed Action's own fields stay opaque to the host.
    const candidateSessionId = namedSessionId ?? (separateSessionTarget || contributed ? null
      : (resolvedInput as Readonly<Record<string, unknown>>).sessionId);
    if (typeof candidateSessionId === 'string') {
      hadSessionTargetCandidate = true;
      const resolvedExecutor = await ensureExecutor();
      const resolved = await resolvedExecutor!.resolveSessionTarget(candidateSessionId);
      if (!resolved.ok) {
        throw Object.assign(new Error(`Could not resolve Session: ${candidateSessionId}`), {
          expectedFailure: true,
          code: resolved.code,
          candidates: resolved.candidates,
        });
      }
      defaultSessionId = resolved.sessionId;
      if (namedSessionId === null) resolvedInput = Object.freeze({ ...resolvedInput, sessionId: resolved.sessionId });
    }
  }
  const invocationOptions = {
    ...context,
    actionRequestId: invocation.requestId,
    ...(defaultSessionId ? { defaultSessionId } : {}),
    ...(separateSessionTarget && defaultSessionId ? { externalActionTarget: { kind: 'session' as const, sessionId: defaultSessionId } }
      : executionTarget ? { externalActionTarget: executionTarget } : {}),
  };
  approvalInput = resolvedInput;
  const readAction = (actionId: ActionId, input: unknown) => executeAction(actionId, input, { ...context,
    actionRequestId: randomUUID() });
  let reopenedSecretApproval: Awaited<ReturnType<typeof import('@/cli/actions/adapters/sessionSecretRequest').readPendingSessionSecretApproval>> = null;
  let data: unknown;
  let automationNotices: ActionExecuteResult['automationNotices'];
  if ((isUpload || isDownload) && machineId && fixedServer && credentials) {
    const [{ createCredentialedFilesystemTransferClient }, { FilesystemUploadInputSchema, FilesystemDownloadInputSchema }] = await Promise.all([
      import('@/machines/transfer/createCredentialedFilesystemTransferClient'),
      import('@happier-dev/protocol/actions/filesystemActionFamily'),
    ]);
    const transfer = await createCredentialedFilesystemTransferClient({ credentials, ...fixedServer,
      executeAction: async (actionId, input, context) => await executeAction(actionId, input, { ...invocationOptions, ...context }),
      ...(signal ? { signal } : {}),
    });
    try {
      const outcome = isUpload
        ? await transfer.client.upload({ ...FilesystemUploadInputSchema.parse(resolvedInput), sourcePath: sourcePath!, targetMachineId: machineId,
            serverId: fixedServer.serverId, ...(signal ? { signal } : {}) })
        : await (() => {
            const downloadInput = FilesystemDownloadInputSchema.parse(resolvedInput);
            return transfer.client.download({ ...downloadInput, destinationId: downloadInput.destination.destinationId,
              destinationPath: destinationPath!, targetMachineId: machineId, serverId: fixedServer.serverId, ...(signal ? { signal } : {}) });
          })();
      data = unwrapOuterActionResult('kind' in outcome || outcome.success ? { ok: true, result: outcome }
        : { ok: false, error: outcome.error, errorCode: outcome.errorCode ?? 'filesystem_transfer_failed', details: outcome });
    } finally { await transfer.close(); }
  } else {
    let executed: ActionExecuteResult | null = null;
    if (useLiveDaemonFastPath && localInvocation && credentials && !hadSessionTargetCandidate && !executorPromise) {
      const { tryExecuteLiveDaemonSignedRootAction } = await import('@/session/actions/liveDaemonSignedRootAction');
      const fastPath = await tryExecuteLiveDaemonSignedRootAction({
        spec: localInvocation.spec,
        input: resolvedInput,
        requestId: invocation.requestId,
        credentials,
        readCredentials,
        externalActionClient: true,
        ...(fixedServer ? { serverId: fixedServer.serverId, serverApiUrl: fixedServer.serverApiUrl } : {}),
        ...(serverIdentityId ? { serverIdentityId } : {}),
        ...(machineId ? { machineId } : {}),
        ...(executionTarget ? { externalActionTarget: executionTarget } : {}),
        ...(onApprovalRequested ? { onApprovalRequested } : {}),
        ...(signal ? { signal } : {}),
      });
      if (fastPath.kind === 'handled') {
        executed = fastPath.result;
      } else if (fastPath.liveDaemonTargetProbe) {
        liveDaemonTargetProbe = fastPath.liveDaemonTargetProbe;
      }
    }
    executed ??= await executeAction(invocation.actionId, resolvedInput, invocationOptions);
    if (invocation.actionId === MACHINE_STORAGE_CATEGORY_LIST_ACTION_ID) {
      const { collectCliStorageCategoryOutput } = await import('@/cli/actions/adapters/storageCategoryOutput');
      executed = await collectCliStorageCategoryOutput(resolvedInput, executed, page =>
        executeAction(MACHINE_STORAGE_CATEGORY_LIST_ACTION_ID, page, { ...invocationOptions, actionRequestId: randomUUID() }));
    }
    automationNotices = executed.automationNotices;
    if (!executed.ok && executed.errorCode === 'confidential_choice_required'
      && invocation.actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 && credentials) {
      const { artifactId } = readRecord(resolvedInput);
      if (typeof artifactId === 'string') {
        const { readPendingSessionSecretApproval } = await import('@/cli/actions/adapters/sessionSecretRequest');
        reopenedSecretApproval = await readPendingSessionSecretApproval(artifactId, readAction);
        if (reopenedSecretApproval) data = { kind: 'approval_request_created', artifactId, actionId: SECRET_REQUEST_ACTION_ID_V1 };
      }
    }
    if (!reopenedSecretApproval) data = unwrapOuterActionResult(executed);
  }
  if (invocation.actionId === APPROVAL_REQUEST_DECIDE_ACTION_ID_V1 && data && typeof data === 'object'
    && 'status' in data && data.status === 'failed') {
    const failure = 'execution' in data ? parseActionExecuteFailure(data.execution) : null;
    throwActionFailure({
      ...(failure ?? { ok: false, errorCode: 'approval_execution_failed', error: 'Approval execution failed.' }),
      ...(automationNotices ? { automationNotices } : {}),
    });
  }
  const operationAction = json && invocation.actionId === ACTION_INVOKE_ACTION_ID_V1
    ? contributed ?? (await import('@/session/actions/createDaemonPluginActionExecutor')).readPluginActionExecutionReference(invocation.actionId, resolvedInput)
    : null;
  const operationReceipt = operationAction ? { operationRequestIdentity: {
    actionId: formatQualifiedPluginActionId(operationAction),
    requestId: invocation.requestId,
  } } : {};
  const { tryHandleApprovalRequestCreated } = await import('@/cli/commands/session/shared/tryHandleApprovalRequestCreated');
  if (sessionMcp && await tryHandleApprovalRequestCreated({
    envelopeKind: 'actions_invoke', json, result: data, automationNotices, ...operationReceipt,
  })) return;
  const receipt = readRecord(data);
  const pending = receipt.actionId === SECRET_REQUEST_ACTION_ID_V1
    ? ActionApprovalRequestCreatedResultAnswerSchema.safeParse(data).data
    : undefined;
  if (pending && pending.artifactId === receipt.artifactId) {
    const server = fixedServer ?? currentServer;
    const answer = !json && server && credentials && executorOptions
      ? await (await import('@/cli/actions/adapters/sessionSecretRequest')).tryAnswerLocalSessionSecretRequest({
          artifactId: pending.artifactId, credentials, signal,
          server: { ...server, serverIdentityId },
          currentLifecycle: !fixedServer,
          approval: reopenedSecretApproval ?? undefined,
          readAction,
        }) : null;
    if (answer) data = unwrapOuterActionResult(answer);
    else {
      if (json) await printJsonEnvelope({ ok: true, kind: 'actions_invoke', data: { ...pending, approveIn: 'app' } });
      else console.log(`Approval requested: ${pending.artifactId}. Open the Inbox in the Happier app to answer.`);
      return;
    }
  }
  let classifyImmediateResult = !wait;
  if (wait) {
    const address = invocation.actionId === 'action.operations.get' ? null
      : await readFiniteActionOperationAddress(resolvedInput, data, localInvocation?.spec.completion);
    if (address) {
      // Environment-token admission consumes the submitted protected scope;
      // operation custody remains the exact returned address, not placement.
      const { API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
      const environmentId = API_TOKEN_ENVIRONMENT_WORK_ACTION_IDS_V1.some(id => id === invocation.actionId)
        && resolvedInput && typeof resolvedInput === 'object' && 'environmentId' in resolvedInput
        ? resolvedInput.environmentId : undefined;
      const observationInput = { ...address,
        ...(typeof environmentId === 'string' ? { environmentId } : {}), waitForTerminal: true };
      const observation = withActionAutomationNoticesV1(await executeAction('action.operations.get', observationInput,
        { ...invocationOptions, actionRequestId: randomUUID() }), automationNotices);
      automationNotices = observation.automationNotices;
      const observed = unwrapOuterActionResult(observation);
      data = await readFiniteActionOutcome({ actionId: 'action.operations.get', input: observationInput, result: observed });
    } else {
      data = await readFiniteActionOutcome({ actionId: invocation.actionId, input: resolvedInput, result: data });
      classifyImmediateResult = isProjectWorkspaceSyncOpenActionV1(invocation.actionId);
    }
  }
  if (await tryHandleApprovalRequestCreated({ envelopeKind: 'actions_invoke', json, result: data, automationNotices, ...operationReceipt })) return;
  // Observed operations already present their outcome. A direct Projects Open
  // refusal can arrive even with --wait, before an operation address exists.
  const refused = classifyImmediateResult ? await (await import('@/cli/actions/commandPresentation')).classifyActionCliResult(
    invocation.actionId, (await import('./session/shared/normalizeActionExecuteResult')).unwrapCliActionSuccessPayload(data)) : null;
  if (refused) throwActionFailure({ ok: false, errorCode: refused.errorCode, error: refused.errorMessage ?? refused.errorCode,
    ...(refused.details === undefined ? {} : { details: refused.details }),
    ...(refused.effectAttempted === undefined ? {} : { effectAttempted: refused.effectAttempted }),
    ...(refused.failureCause ? { failureCause: refused.failureCause } : {}),
    ...(automationNotices ? { automationNotices } : {}) });
  if (json) {
    await printJsonEnvelope({ ok: true, kind: 'actions_invoke', data, ...operationReceipt,
      ...(automationNotices ? { automationNotices } : {}) });
    return;
  }
  const reviewText = invocation.actionId === APPROVAL_REQUEST_GET_ACTION_ID_V1
    ? (await import('@happier-dev/protocol/actions/actionApprovalPresentation')).describeTerminalApprovalReadText(data) : null;
  if (reviewText === null) await writeJsonStdout(data, { pretty: true });
  else console.log(stripVTControlCharacters(reviewText).replace(/[\p{Cc}&&[^\n]]/gv, ' '));
  const { loadActionCliPresentation, printActionCliSuccessDetail, printActionCliSuccessWarning } =
    await import('@/cli/actions/commandPresentation');
  printActionCliSuccessDetail(await loadActionCliPresentation(invocation.actionId), data);
  await printActionCliSuccessWarning(invocation.actionId, data);
}

export async function handleActionsCommand(
  args: string[],
  deps: Partial<ActionCliExecutionDeps> = {},
  signal?: AbortSignal,
): Promise<void> {
  const subcommand = args[0];
  if (subcommand === 'search' || subcommand === 'get' && !isDeploymentCiStepCommand(['actions', ...args])) {
    const { resolveAdmittedActionCliCommand } = await import('@/cli/commandRegistry');
    const command = await resolveAdmittedActionCliCommand(['actions', subcommand]);
    if (!command) throw new Error(`Missing compiled actions ${subcommand} command.`);
    const { runCompiledActionCliCommand } = await import('@/cli/actions/executeCommand');
    await runCompiledActionCliCommand({
      command,
      argv: ['actions', ...args],
      ...(signal ? { signal } : {}),
      deps,
    });
    return;
  }
  // This producer supplies the same identity to dispatch and every failure,
  // including argument/authentication failures before an executor exists.
  const requestId = args[0] === 'invoke' ? readRawFlagValue(args, ACTION_CLI_REQUEST_ID_FLAG) ?? randomUUID() : undefined;
  let home: ActionCliFixedServerTarget | undefined;
  try {
    const run = () => execute(args, { ...DEFAULT_DEPS, ...deps }, target => { home = target ?? undefined; }, signal, requestId);
    if (requestId && parseQualifiedPluginActionId(args[1] ?? '')) {
      const { runWithCliPluginActionDiscovery } = await import('@/session/actions/cliPluginActionDiscoveryScope');
      await runWithCliPluginActionDiscovery(requestId, run);
    } else await run();
  }
  catch (error) {
    const {
      formatCliActionFailureText,
      normalizeCliActionThrownError,
      projectCliActionFailure,
    } = await import('./session/shared/normalizeActionExecuteResult');
    const candidate = error instanceof Error ? error as ActionCommandError : null;
    const mapped = error instanceof SavedSecretsInputFailure
      ? { failure: { ...error.failure, errorMessage: error.message }, unexpected: false }
      : candidate?.expectedFailure ? { failure: { errorCode: String(candidate.code ?? 'action_failed'), errorMessage: candidate.message,
        ...(Array.isArray(candidate.candidates) ? { candidates: candidate.candidates.filter((value): value is string => typeof value === 'string') } : {}) }, unexpected: false }
      : normalizeCliActionThrownError(error, home);
    const exitCode = hasInvokeOption(args, INVOKE_WAIT_FLAG) && supportsFiniteActionOutcome(await loadSignedRootActionSpecAsync(args[1] ?? ''))
      ? finiteActionExitCode(mapped.failure.errorCode, mapped.unexpected) : mapped.unexpected ? 2 : 1;
    const actionId = subcommand === 'invoke' ? args[1] : undefined;
    const failureCause = 'failureCause' in mapped.failure ? mapped.failure.failureCause : undefined;
    if (wantsJson(args)) await printJsonEnvelope({ ok: false, kind: `actions_${args[0] ?? 'help'}`, error: projectCliActionFailure(mapped.failure, requestId, { actionId, ...home }),
      ...('automationNotices' in mapped.failure && mapped.failure.automationNotices
        ? { automationNotices: mapped.failure.automationNotices } : {}) }, { exitCode });
    else if (mapped.failure.errorCode === PQ_ACCOUNT_FOREIGN_MACHINE && failureCause && 'nativeErrorReason' in failureCause
      && failureCause.nativeErrorReason === TEAM_PRESET_ENCRYPTED_ACCOUNT_REASON) {
      const { configuration } = await import('@/configuration');
      const selectedHome = readActionCliServerId(args, true);
      const webappUrl = selectedHome && selectedHome !== configuration.activeServerId
        ? (await (deps.getServerProfileFn ?? getServerProfile)(selectedHome).catch(() => null))?.webappUrl
        : configuration.webappUrl;
      console.error(webappUrl ? `${mapped.failure.errorMessage}\n${stripVTControlCharacters(webappUrl).replace(/\p{Cc}/gu, '')}` : mapped.failure.errorMessage);
      process.exitCode = exitCode;
    } else {
      console.error(fail(formatCliActionFailureText(undefined, mapped.failure, { requestId, actionId, ...home })));
      if (mapped.failure.candidates?.length) {
        console.error(`Candidates: ${mapped.failure.candidates.join(', ')}`);
      }
      if (mapped.failure.errorCode === 'invalid_arguments' || mapped.failure.errorCode === 'unknown_subcommand') {
        (await import('../actions/discoveryHelp')).showHelp();
      }
      process.exitCode = exitCode;
    }
  }
}

export async function handleActionsCliCommand(context: CommandContext): Promise<void> {
  await handleActionsCommand(context.args.slice(1), DEFAULT_DEPS, context.signal);
}
