import { requireAcpExecutionRunConversation } from '@happier-dev/plugin-sdk/agents/runtime';
import {
  type AgentConversationOpener,
  type AgentRuntimeContext,
  type AgentRuntimeFactory,
  type AgentExecutionRunOpenRequest,
  type AgentExecutionRunRuntimeContextV1,
  type AgentExecutionRunConversationEventV1,
  type AgentExecutionRunConversationRuntimeV1,
  type AgentSessionOpenRequest,
  type AgentSessionRuntimeFactory,
  type AgentSessionRuntimeContext,
  type AgentSessionRuntime,
  type AgentSessionRuntimeEvent,
  AgentRuntimeJsonValueSchema,
} from '@happier-dev/plugin-sdk/agents/runtime';
import { isPluginError, isRecord, PluginError } from '@happier-dev/plugin-sdk';
import { isAbsolute, join } from 'node:path';

export { geminiExternalSessionsContribution } from '../surfaces/sessions/external/contribution.js';

import { createGeminiAcpPermissions, GEMINI_ACP_RUNTIME_DEFINITION } from '../acp/definition.js';
import { buildGeminiAcpToolNameResolver } from '../acp/toolNames.js';
import {
  GEMINI_ACP_AUTH_META_ENV,
  GEMINI_ACP_AUTH_METHOD_ENV,
  resolveGeminiAcpFlag,
  resolveGeminiApiKeyFromEnv,
  resolveGeminiAuthConfig,
} from '../auth/resolution.js';
import { prepareGeminiNativeMcpShaping } from '../mcp/shaping.js';
import { restoreReleasedGeminiChat } from '../connectedServices/chatSessionFiles.js';
import { createGeminiConnectedServiceRuntimeAuthAdapter } from '../connectedServices/runtimeAuthAdapter.js';
import { GEMINI_NATIVE_CONFIG_SOURCE_ENV_KEY, GEMINI_NATIVE_PATH_ENV_KEYS, readGeminiNativePathEnvironment, resolveGeminiConfigPaths, resolveGeminiSessionHome } from '../utils/configPaths.js';

const geminiRuntimeAuthAdapter = createGeminiConnectedServiceRuntimeAuthAdapter();

function projectGeminiRuntimeAuthFailure<Event extends AgentSessionRuntimeEvent | AgentExecutionRunConversationEventV1>(event: Event): Event {
  if (event.kind !== 'turn-failed' && event.kind !== 'runtime-ended' && event.kind !== 'input-rejected'
    && event.kind !== 'input-custody-unknown' && event.kind !== 'input-delivery-failed') return event;
  const diagnostic = 'issue' in event ? event.issue : event.diagnostic;
  if (!diagnostic || !isRecord(diagnostic.details)) return event;
  const classification = geminiRuntimeAuthAdapter.classifyRuntimeAuthFailure({ target: { agentId: 'gemini' }, error: diagnostic });
  if (!classification) return event;
  return { ...event, ['issue' in event ? 'issue' : 'diagnostic']: { ...diagnostic, details: {
    ...diagnostic.details, runtimeAuthClassification: AgentRuntimeJsonValueSchema.parse(classification),
  } } };
}

function buildGeminiLaunchEnvironment(
  values: Readonly<Record<string, string>>,
  unset: readonly string[],
  inherited: Readonly<Record<string, string | undefined>>,
): Readonly<Record<string, string | undefined>> {
  const env: Record<string, string | undefined> = { ...values, ...readGeminiNativePathEnvironment(values, unset, inherited) };
  for (const key of Object.keys(env)) {
    if (unset.some(name => name.toUpperCase() === key.toUpperCase())) delete env[key];
  }
  return env;
}

function ignoredGeminiAcpAuthControlEnv(env: Readonly<Record<string, string | undefined>>): Record<string, string> {
  const overlay: Record<string, string> = {};
  if (Object.prototype.hasOwnProperty.call(env, GEMINI_ACP_AUTH_METHOD_ENV)) overlay[GEMINI_ACP_AUTH_METHOD_ENV] = '';
  if (Object.prototype.hasOwnProperty.call(env, GEMINI_ACP_AUTH_META_ENV)) overlay[GEMINI_ACP_AUTH_META_ENV] = '';
  return overlay;
}

function openGeminiConversation(
  request: AgentSessionOpenRequest,
  host: AgentSessionRuntimeContext,
): Promise<AgentSessionRuntime>;
function openGeminiConversation(
  request: AgentExecutionRunOpenRequest,
  host: AgentExecutionRunRuntimeContextV1,
): Promise<AgentExecutionRunConversationRuntimeV1>;
async function openGeminiConversation(
  request: AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  host: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
): Promise<AgentSessionRuntime | AgentExecutionRunConversationRuntimeV1> {
  if ('runId' in request) {
    const open = requireAcpExecutionRunConversation(host.protocols.acp);
    const runtime = await openGeminiAcpRuntime(request, host, open);
    return { ...runtime, watch(listener: Parameters<typeof runtime.watch>[0]) {
      return runtime.watch(event => listener(projectGeminiRuntimeAuthFailure(event)));
    } };
  }
  const runtime = await openGeminiAcpRuntime(request, host,
    (preparedRequest, options) => host.protocols.acp.open(preparedRequest, options));
  return { ...runtime, watch(listener: Parameters<typeof runtime.watch>[0]) {
    return runtime.watch(event => listener(projectGeminiRuntimeAuthFailure(event)));
  } };
}

/** Gemini reads its trust once, at its start, so a Session that leaves YOLO continues in a new process without it. */
function keepGeminiFolderTrustInYolo(
  updateConfiguration: NonNullable<AgentSessionRuntime['updateConfiguration']>,
): NonNullable<AgentSessionRuntime['updateConfiguration']> {
  return async (update, options) => update.permissionIntent.value === 'yolo'
    ? await updateConfiguration(update, options)
    : { status: 'unsupported', diagnostic: { code: 'gemini_folder_trust_restart_required', severity: 'error',
      message: 'Gemini leaves YOLO by starting again.', details: { status: 'requires_restart' } } };
}

async function openGeminiAcpRuntime<
  Request extends AgentSessionOpenRequest | AgentExecutionRunOpenRequest,
  Runtime extends Readonly<{ dispose(): void | Promise<void> }> & Partial<Pick<AgentSessionRuntime, 'updateConfiguration'>>,
>(
  request: Request,
  context: AgentSessionRuntimeContext | AgentExecutionRunRuntimeContextV1,
  open: (
    request: Request,
    options: Parameters<AgentRuntimeContext['protocols']['acp']['open']>[1],
  ) => Promise<Runtime>,
): Promise<Runtime> {
  const requestedLaunchEnvironment = request.launchEnvironment ?? { values: {}, unset: [] };
  if (!context.services.exec.readEnvironment) {
    throw new PluginError({ code: 'plugin_service_unavailable', message: 'Inherited Session environment is unavailable.' });
  }
  const launchValues = { ...requestedLaunchEnvironment.values };
  const nativeConfigSource = launchValues[GEMINI_NATIVE_CONFIG_SOURCE_ENV_KEY]?.trim();
  delete launchValues[GEMINI_NATIVE_CONFIG_SOURCE_ENV_KEY];
  const inherited = context.services.exec.readEnvironment([...GEMINI_NATIVE_PATH_ENV_KEYS, 'USERPROFILE']);
  const sourceEnv = buildGeminiLaunchEnvironment(
    launchValues,
    requestedLaunchEnvironment.unset,
    inherited,
  );
  const auth = resolveGeminiAuthConfig(sourceEnv, resolveGeminiApiKeyFromEnv(sourceEnv));
  const authControlEnv = ignoredGeminiAcpAuthControlEnv(sourceEnv);
  const noTools = request.configuration?.unlistedTools === 'deny' && request.configuration.allowedTools?.length === 0;
  const providerAuth = request.providerBinding ? { type: 'gemini-api-key' as const, cwd: request.cwd } : undefined;
  const providerModel = request.providerBinding?.model;
  // The Session launch preference names the reusable native home. HOME by
  // itself is also present on launches with no admitted journal placement.
  const { GEMINI_CLI_HOME: selectedHome } = readGeminiNativePathEnvironment(launchValues, requestedLaunchEnvironment.unset, {});
  const journalHome = resolveGeminiSessionHome({ GEMINI_CLI_HOME: selectedHome });
  const configSourceHome = (selectedHome === '' || (providerAuth && journalHome)) && nativeConfigSource && isAbsolute(nativeConfigSource)
    && !requestedLaunchEnvironment.unset.some(key => key.toUpperCase() === GEMINI_NATIVE_CONFIG_SOURCE_ENV_KEY)
    ? nativeConfigSource : journalHome;
  const configSourceEnv = configSourceHome ? { ...sourceEnv, GEMINI_CLI_HOME: configSourceHome } : sourceEnv;
  const journal = journalHome ? { home: journalHome, logger: context.services.logger } : undefined;
  const activeServerDir = context.session?.services.activeServerDir;
  if (!('runId' in request) && request.kind === 'resume' && journalHome && activeServerDir) {
    await restoreReleasedGeminiChat({ activeServerDir, targetHomeDir: journalHome,
      sessionId: request.sessionId, vendorResumeId: request.providerSessionId, cwd: request.cwd });
  }
  let shaping: Awaited<ReturnType<typeof prepareGeminiNativeMcpShaping>>;
  let skillsDelivered = request.skills ? true : undefined;
  try {
    shaping = await prepareGeminiNativeMcpShaping(configSourceEnv, request.configuration, request.skills, providerAuth, journal);
  } catch (error) {
    if (!request.skills || (isPluginError(error) && !error.retryable)) throw error;
    // Reuse the native-home owner without the optional skills after failed delivery.
    shaping = await prepareGeminiNativeMcpShaping(configSourceEnv, request.configuration, undefined, providerAuth, journal);
    skillsDelivered = false;
  }
  // Gemini refuses YOLO in a folder it doesn't trust. Choosing YOLO answers that for this process;
  // Gemini writes nothing to the person's trusted folders for it.
  const trustsFolder = request.configuration?.permissionIntent.value === 'yolo';
  try {
    const launchEnvironmentOverrides = {
      ...shaping.env,
      ...(trustsFolder ? { GEMINI_CLI_TRUST_WORKSPACE: 'true' } : {}),
      ...authControlEnv,
      ...(auth.launchEnv ?? {}),
    };
    const flag = await resolveGeminiAcpFlag(context.services.exec, {
      env: {
        ...sourceEnv,
        ...launchEnvironmentOverrides,
      },
      signal: context.signal,
    });
    const launchEnvironment = {
      values: {
        ...launchValues,
        ...launchEnvironmentOverrides,
      },
      unset: requestedLaunchEnvironment.unset.filter(
        (key) => !Object.prototype.hasOwnProperty.call(launchEnvironmentOverrides, key),
      ),
    };
    const session = await open({ ...request, launchEnvironment, ...(noTools ? { mcpServers: {} } : {}) }, {
      transport: {
        kind: 'stdio',
        executable: { kind: 'systemTool', id: 'gemini-cli' },
        args: [flag],
        env: shaping.env,
        timeouts: {
          initializeMs: GEMINI_ACP_RUNTIME_DEFINITION.timeouts.initMs,
          idleMs: GEMINI_ACP_RUNTIME_DEFINITION.timeouts.idleMs,
        },
      },
      definition: { ...GEMINI_ACP_RUNTIME_DEFINITION, toolNameResolver: buildGeminiAcpToolNameResolver(request),
        permissions: createGeminiAcpPermissions(join(resolveGeminiConfigPaths(shaping.env).geminiDir, 'tmp')),
        ...(providerModel ? { models: {
          projectModel: (_rawModel, normalizedModel) => normalizedModel,
          projectModelState: ({ normalizedModelState }) => (
            normalizedModelState.currentModelId === providerModel.id
              && !normalizedModelState.availableModels.some(model => model.id === providerModel.id)
              ? { ...normalizedModelState, availableModels: [...normalizedModelState.availableModels, providerModel] }
              : normalizedModelState
          ),
        } } : {}),
      },
    });
    let disposed = false;
    return {
      ...session,
      ...(trustsFolder && session.updateConfiguration
        ? { updateConfiguration: keepGeminiFolderTrustInYolo(session.updateConfiguration.bind(session)) } : {}),
      ...(skillsDelivered !== undefined ? { skillsDelivered } : {}),
      async dispose() {
        if (disposed) return;
        disposed = true;
        try {
          await session.dispose();
        } finally {
          await shaping.cleanup();
        }
      },
    };
  } catch (error) {
    await shaping.cleanup();
    throw error;
  }
}

const ephemeralRunIsolation: NonNullable<AgentSessionRuntimeFactory['ephemeralRunIsolation']> = {
  async prepare({ launchEnvironment }) {
    // Keep the selected settings source. The opener's private launch tree
    // holds the conversation for this one-off Run and removes it on dispose.
    const { GEMINI_CLI_HOME: selectedHome } = readGeminiNativePathEnvironment(launchEnvironment.values, launchEnvironment.unset, {});
    const home = resolveGeminiSessionHome({ GEMINI_CLI_HOME: selectedHome });
    if (!home) return { status: 'admitted' };
    return { status: 'admitted', environment: {
      GEMINI_CLI_HOME: '',
      [GEMINI_NATIVE_CONFIG_SOURCE_ENV_KEY]: home,
    } };
  },
};

export const createGeminiAgentRuntime = ((_context?: Parameters<AgentRuntimeFactory>[0]) => ({
  sessions: {
    open: openGeminiConversation satisfies AgentConversationOpener,
    ephemeralRunIsolation,
  },
})) satisfies AgentRuntimeFactory;
