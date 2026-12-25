import { isSessionHappierToolsEnabled } from '@happier-dev/protocol/reach/sessionCapabilityMetadataV1';
import { resolveCodingPromptBehaviorV1, usesBackgroundSessionTitleV1 } from '@happier-dev/protocol/prompts/codingPromptBehaviorV1';
import {
  formatProjectComputeAgentGuidanceV1,
  type ProjectComputeAgentGuidanceInputV1,
} from '@happier-dev/protocol/workspaces/projectAgentGuidanceV1';
import { readSessionCreationCorrespondence } from '@happier-dev/protocol/sessions/creation/sessionCreationCorrespondenceV1';
import type { AgentToolsDelivery, PromptBlockV1 } from '@happier-dev/protocol';

import { buildHappierToolsPromptAppendix, buildHappierToolsScriptRunnerExample } from '@/agent/tools/happierTools/runtime/buildHappierToolsPromptAppendix';
import { buildHappierCompactVisualPromptGuidance } from '@/agent/tools/happierTools/runtime/visualActionPromptGuidance';

export function resolveCodingToolDeliveryBlocks(args: Readonly<{
  delivery: AgentToolsDelivery;
  sessionId: string;
  directory: string;
  memoryRecallGuidance?: Readonly<{
    enabled?: boolean;
    machineId?: string | null;
  }>;
  settings?: Record<string, unknown> | null | undefined;
  sessionTitleToolAvailable?: boolean;
  sessionMetadata?: unknown;
  sessionTitled?: boolean;
  createdAsBot?: boolean;
  codeMode?: Readonly<{ bootstrap: boolean; scriptRunner: boolean; onDemandServers?: readonly string[] }>;
  projectComputeGuidance?: ProjectComputeAgentGuidanceInputV1 | null;
}>): PromptBlockV1[] {
  if (args.delivery === 'unsupported' || !isSessionHappierToolsEnabled(args.sessionMetadata)) return [];
  const behavior = resolveCodingPromptBehaviorV1(args.settings);

  const formattedComputeGuidance = args.projectComputeGuidance
    ? formatProjectComputeAgentGuidanceV1(args.projectComputeGuidance)
    : null;
  const projectComputeGuidanceBlocks: PromptBlockV1[] = formattedComputeGuidance
    ? [{
        id: 'tool_delivery.project_compute_guidance',
        scope: 'tool_delivery',
        text: formattedComputeGuidance.promptBlock,
      }]
    : [];

  // Such an Agent runs in a private directory here, so its own file and shell tools don't reach the Project.
  const workspace = readSessionCreationCorrespondence(args.sessionMetadata)?.recipe.inPlaceWorkspace;
  const serverFolderBlocks: PromptBlockV1[] = workspace?.agent === 'controller' ? [{
    id: 'tool_delivery.server_folder',
    scope: 'tool_delivery',
    text: `This Session's Project is the folder ${workspace.rootPath} on another computer, not your current directory. Read, find and change its files with the Happier Actions \`daemon.filesystem.readFile\`, \`daemon.filesystem.listFiles\`, \`daemon.filesystem.writeFile\`, \`workspace.files.search\` and \`workspace.files.replace\`, with rootPath ${workspace.rootPath}. Run its commands with \`workspace.files.exec\`.`,
  }] : [];

  const scmGuidance: PromptBlockV1 = {
    id: 'tool_delivery.scm',
    scope: 'tool_delivery',
    text: 'For repository pushes and pull requests, use the Happier Actions `scm.remote.push` and `scm.pullRequest.openOrReuse` through `action_execute`. Happier keeps Git and hosting credentials in the host; do not copy them into the Agent home or request them for shell Git/gh commands.\nYou can post [Add machine](happier://settings/machines/add?path=anotherComputer) for the person to tap, or call `workspace.tabs.open` to open a screen directly.',
  };
  const deferredServers = args.codeMode?.onDemandServers?.filter(Boolean) ?? [];
  const deferredSuffix = deferredServers.length > 0 ? ` Deferred MCP servers: ${deferredServers.join(', ')}.` : '';
  if (args.delivery !== 'shell_bridge') return [...serverFolderBlocks, scmGuidance, ...projectComputeGuidanceBlocks, {
    id: 'tool_delivery.visual_actions',
    scope: 'tool_delivery',
    text: buildHappierCompactVisualPromptGuidance({ visualSuggestions: behavior.visualSuggestions }),
  }, ...(args.codeMode?.bootstrap ? [{
    id: 'tool_delivery.session_tool_discovery', scope: 'tool_delivery' as const,
    text: [
      `Use \`tools_search\` to find Actions and configured tools, \`tools_describe\` to read their inputs, and \`tools_call\` to invoke them. Each tool retains its own approval policy.${deferredSuffix}`,
      ...(args.codeMode.scriptRunner ? [
        'For several dependent calls, you can also use `tools run` from the Session shell.',
        buildHappierToolsScriptRunnerExample(),
      ] : []),
    ].join('\n'),
  }] : [])];
  if (!args.sessionId || !args.directory) return [...serverFolderBlocks, scmGuidance, ...projectComputeGuidanceBlocks];

  return [
    ...serverFolderBlocks,
    scmGuidance,
    ...projectComputeGuidanceBlocks,
    {
      id: 'tool_delivery.shell_bridge.happier_tools',
      scope: 'tool_delivery',
      text: buildHappierToolsPromptAppendix({
        sessionId: args.sessionId,
        directory: args.directory,
        sessionTitleUpdatesMode: usesBackgroundSessionTitleV1(behavior, args.createdAsBot) ? 'background' : behavior.sessionTitleUpdates,
        visualSuggestions: behavior.visualSuggestions,
        sessionTitleToolAvailable: args.sessionTitleToolAvailable,
        createdAsBot: args.createdAsBot,
        sessionMetadata: args.sessionMetadata,
        ...(args.sessionTitled === undefined ? {} : { sessionTitled: args.sessionTitled }),
        memoryRecallGuidance: args.memoryRecallGuidance,
        codeMode: args.codeMode,
      }),
    },
  ];
}
