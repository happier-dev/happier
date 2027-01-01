import { createAcpConversationOpener } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentRuntimeFactory, AgentSessionOpenRequest, AgentSessionRuntime, AgentSessionSkillDelivery } from '@happier-dev/plugin-sdk/agents/runtime';

import { prepareOpenedGrokTranscriptSource } from '../externalSessions/agentHostStore.js';

export { grokExternalSessionsContribution } from '../externalSessions/contribution.js';

import { GROK_ACP_COMMAND } from '../preflight/models.js';
import { GROK_SESSION_MODES_WHEN_OMITTED } from '../acp/sessionModes.js';

import {
  buildGrokAcpRuntimeDefinition,
  createGrokAcpRuntimeExtensions,
} from '../acp/definition.js';

const SKILLS_PLUGIN_DIRECTORY_FLAG = '--plugin-dir';

function buildGrokSkillArgs(skills: AgentSessionSkillDelivery | undefined): string[] {
  if (!skills) return [...GROK_ACP_COMMAND.args];
  // The plugin directory is an `agent` option, before the stdio subcommand.
  return [...GROK_ACP_COMMAND.args.slice(0, -1), SKILLS_PLUGIN_DIRECTORY_FLAG, skills.pluginRoot, 'stdio'];
}

// Grok's own `permission_mode` or `yolo` answers for the person in Ask. A limit chosen for this Session or Run is
// narrower, and only this option, before `agent`, wins over that setting. YOLO is Grok's own answer too.
function readGrokPermissionFlag(
  configuration: AgentSessionOpenRequest['configuration'],
  permission = configuration?.permissionIntent.value,
): string | null {
  const limited = permission === 'read-only' || permission === 'plan'
    || (configuration?.unlistedTools === 'deny' && Boolean(configuration.allowedTools?.length));
  return limited ? 'default' : permission === 'yolo' ? 'bypassPermissions' : null;
}

function withGrokPermission(args: string[], permissionFlag: string | null): string[] {
  if (!permissionFlag) return args;
  const agentAt = args.indexOf('agent');
  return [...args.slice(0, agentAt), '--permission-mode', permissionFlag, ...args.slice(agentAt)];
}

export const createGrokAgentRuntime: AgentRuntimeFactory = () => Object.freeze({
  sessions: Object.freeze({ open: createAcpConversationOpener((request, context) => {
    // The open's own notice that the conversation's model is gone, for the model the host picks next.
    const reopened = { modelGone: false };
    const permissionFlag = readGrokPermissionFlag(request.configuration);
    return {
      options: {
        transport: {
          kind: 'stdio',
          executable: { kind: 'systemTool', id: GROK_ACP_COMMAND.toolId },
          args: withGrokPermission(buildGrokSkillArgs(request.skills), permissionFlag),
        },
        skillsPluginDirectoryFlag: SKILLS_PLUGIN_DIRECTORY_FLAG,
        prepareExternalTranscriptSource: ({ environment }) => prepareOpenedGrokTranscriptSource(environment),
        definition: buildGrokAcpRuntimeDefinition(request.launchEnvironment?.values ?? {}, request.providerBinding, reopened),
        sessionModesWhenOmitted: GROK_SESSION_MODES_WHEN_OMITTED,
        extensions: createGrokAcpRuntimeExtensions(context, reopened),
      },
      ...(!('runId' in request) && request.configuration && request.configuration.permissionIntent.value !== 'default'
        && permissionFlag === readGrokPermissionFlag(request.configuration, 'default') ? {
        // Safe Yolo and Default keep the same Grok launch setting. The existing provider approval handler still applies.
        overrides(conversation) {
          // This override is installed only for a Session open.
          const session = conversation as AgentSessionRuntime;
          return {
            send(input, options) {
              if (options?.permissionIntent !== 'default') return session.send(input, options);
              const { permissionIntent: _launchPermission, ...sendOptions } = options;
              return session.send(input, sendOptions);
            },
          } satisfies Pick<AgentSessionRuntime, 'send'>;
        },
      } : {}),
    };
  }) }),
});
