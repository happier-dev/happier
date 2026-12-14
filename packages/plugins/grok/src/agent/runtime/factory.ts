import { createAcpAgentRuntime } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentRuntimeFactory, AgentSessionSkillDelivery } from '@happier-dev/plugin-sdk/agents/runtime';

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

export const createGrokAgentRuntime: AgentRuntimeFactory = () =>
  createAcpAgentRuntime((context, request) => ({
    transport: {
      kind: 'stdio',
      executable: { kind: 'systemTool', id: GROK_ACP_COMMAND.toolId },
      args: buildGrokSkillArgs(request.skills),
    },
    skillsPluginDirectoryFlag: SKILLS_PLUGIN_DIRECTORY_FLAG,
    definition: buildGrokAcpRuntimeDefinition(request.launchEnvironment?.values ?? {}, request.providerBinding),
    sessionModesWhenOmitted: GROK_SESSION_MODES_WHEN_OMITTED,
    ...('workState' in context ? {
      prepareExternalTranscriptSource: ({ environment }) => prepareOpenedGrokTranscriptSource(environment),
      extensions: createGrokAcpRuntimeExtensions(context),
    } : {}),
  }), { executionRunContextV1: true });
