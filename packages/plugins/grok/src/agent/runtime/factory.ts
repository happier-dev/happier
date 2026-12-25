import { createAcpAgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentRuntimeFactory, AgentSessionOpenRequest, AgentSessionSkillDelivery } from '@happier-dev/plugin-sdk/agents/runtime';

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
function withGrokPermission(args: string[], configuration: AgentSessionOpenRequest['configuration']): string[] {
  const permission = configuration?.permissionIntent.value;
  const limited = permission === 'read-only' || permission === 'plan'
    || (configuration?.unlistedTools === 'deny' && Boolean(configuration.allowedTools?.length));
  const own = limited ? 'default' : permission === 'yolo' ? 'bypassPermissions' : null;
  if (!own) return args;
  const agentAt = args.indexOf('agent');
  return [...args.slice(0, agentAt), '--permission-mode', own, ...args.slice(agentAt)];
}

export const createGrokAgentRuntime: AgentRuntimeFactory = () =>
  createAcpAgentRuntime((context, request) => {
    // The open's own notice that the conversation's model is gone, for the model the host picks next.
    const reopened = { modelGone: false };
    return {
      transport: {
        kind: 'stdio',
        executable: { kind: 'systemTool', id: GROK_ACP_COMMAND.toolId },
        args: withGrokPermission(buildGrokSkillArgs(request.skills), request.configuration),
      },
      skillsPluginDirectoryFlag: SKILLS_PLUGIN_DIRECTORY_FLAG,
      prepareExternalTranscriptSource: ({ environment }) => prepareOpenedGrokTranscriptSource(environment),
      definition: buildGrokAcpRuntimeDefinition(request.launchEnvironment?.values ?? {}, request.providerBinding, reopened),
      sessionModesWhenOmitted: GROK_SESSION_MODES_WHEN_OMITTED,
      ...('workState' in context ? {
        extensions: createGrokAcpRuntimeExtensions(context, reopened),
      } : {}),
    };
  });
