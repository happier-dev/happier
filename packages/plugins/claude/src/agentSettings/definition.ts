import type { PluginSettingsContribution } from '@happier-dev/plugin-sdk/settings';
import {
  CLAUDE_IDLE_RELEASE_ENABLED_SETTING_KEY,
  CLAUDE_IDLE_RELEASE_TIMEOUT_SETTING_KEY,
  DEFAULT_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES,
  MAX_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES,
} from './idleRelease.js';
import {
  CLAUDE_SESSION_RETENTION_SETTING_ID,
  claudeSessionRetentionSettingJsonSchema,
  type ClaudeSessionRetentionPolicyV1,
} from '../protocol/sessionRetention.js';

import {
  CLAUDE_SETTING_SOURCES_V2,
  CLAUDE_REMOTE_DEBUG_CATEGORIES,
  CLAUDE_UNIFIED_TERMINAL_HOSTS,
  CLAUDE_UNIFIED_TERMINAL_RESPONSE_LOCATIONS,
  CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICES,
  DEFAULT_CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICE,
  MAX_CLAUDE_REMOTE_ADVANCED_OPTIONS_JSON_CHARS,
  type ClaudeUnifiedTerminalHost,
  type ClaudeUnifiedTerminalResponseLocation,
  type ClaudeUnifiedTerminalResumeChoice,
} from '@happier-dev/plugin-sdk/agents';
export {
  CLAUDE_SETTING_SOURCES_V2,
  CLAUDE_REMOTE_DEBUG_CATEGORIES,
  CLAUDE_UNIFIED_TERMINAL_HOSTS,
  CLAUDE_UNIFIED_TERMINAL_RESPONSE_LOCATIONS,
  CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICES,
  DEFAULT_CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICE,
  MAX_CLAUDE_REMOTE_ADVANCED_OPTIONS_JSON_CHARS,
  type ClaudeUnifiedTerminalHost,
  type ClaudeUnifiedTerminalResponseLocation,
  type ClaudeUnifiedTerminalResumeChoice,
} from '@happier-dev/plugin-sdk/agents';

export type ClaudeSettingSourceV2 = (typeof CLAUDE_SETTING_SOURCES_V2)[number];
export type ClaudeRemoteDebugCategory = (typeof CLAUDE_REMOTE_DEBUG_CATEGORIES)[number];

export const CLAUDE_YOLO_REMOVAL_SAFETY_POLICY_SETTING_KEY = 'claudeYoloRemovalSafetyPolicy';
const CLAUDE_YOLO_REMOVAL_SAFETY_POLICIES = [
  { value: 'ask', title: 'Ask', description: 'Show the request and wait for your decision.' },
  { value: 'deny', title: 'Deny automatically', description: 'Decline the request without asking you.' },
  {
    value: 'allow_once',
    title: 'Approve automatically',
    description: 'Approve each matching command once. The command runs without review.',
  },
] as const;
export type ClaudeYoloRemovalSafetyPolicy = (typeof CLAUDE_YOLO_REMOVAL_SAFETY_POLICIES)[number]['value'];
const DEFAULT_CLAUDE_YOLO_REMOVAL_SAFETY_POLICY: ClaudeYoloRemovalSafetyPolicy = 'ask';

export function resolveClaudeYoloRemovalSafetyPolicy(raw: unknown): ClaudeYoloRemovalSafetyPolicy {
  return CLAUDE_YOLO_REMOVAL_SAFETY_POLICIES.find(({ value }) => value === raw)?.value
    ?? DEFAULT_CLAUDE_YOLO_REMOVAL_SAFETY_POLICY;
}

export const CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICIES = [
  'ask_every_time',
  'always_trust_happier_workspaces',
  'always_reject_happier_workspaces',
] as const;
export type ClaudeUnifiedTerminalWorkspaceTrustPolicy =
  (typeof CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICIES)[number];
export const DEFAULT_CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICY:
  ClaudeUnifiedTerminalWorkspaceTrustPolicy = 'ask_every_time';

export function normalizeClaudeUnifiedTerminalWorkspaceTrustPolicy(raw: unknown): ClaudeUnifiedTerminalWorkspaceTrustPolicy | null {
  return CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICIES.find(policy => policy === raw) ?? null;
}

const BOOLEAN_ANALYTICS = {
  trackCurrentState: true,
  trackChanges: true,
  valueKind: 'boolean',
  privacy: 'safe',
  identityScope: 'person',
} as const;
export const CLAUDE_CODE_MODE_SETTING_KEY = 'claudeCodeModeEnabled';

const ENUM_ANALYTICS = {
  trackCurrentState: true,
  trackChanges: true,
  valueKind: 'enum',
  privacy: 'safe',
  identityScope: 'person',
} as const;

const ENUM_ARRAY_ANALYTICS = {
  ...ENUM_ANALYTICS,
  serializeCurrentRule: 'orderedEnumArrayJoin',
} as const;

const JSON_OBJECT_PRESENCE_ANALYTICS = {
  trackCurrentState: true,
  trackChanges: true,
  valueKind: 'presence',
  privacy: 'presence_only',
  identityScope: 'person',
  serializeCurrentRule: 'jsonObjectStringPresence',
} as const;

function localized(key: string, fallback: string) {
  return { key, fallback };
}

function fieldTitle(fieldId: string, fallback: string) {
  return localized(`settingsAgents.plugins.claude.fields.${fieldId}.title`, fallback);
}

function fieldDescription(fieldId: string, fallback: string) {
  return localized(`settingsAgents.plugins.claude.fields.${fieldId}.subtitle`, fallback);
}

function option(
  fieldId: string,
  value: string,
  title: string,
  description: string,
) {
  return {
    value,
    title: localized(
      `settingsAgents.plugins.claude.fields.${fieldId}.options.${value}.title`,
      title,
    ),
    description: localized(
      `settingsAgents.plugins.claude.fields.${fieldId}.options.${value}.subtitle`,
      description,
    ),
  };
}

const CLAUDE_AGENT_SETTINGS_FIELDS = [
  {
    id: CLAUDE_SESSION_RETENTION_SETTING_ID,
    title: fieldTitle(CLAUDE_SESSION_RETENTION_SETTING_ID, 'Local session retention'),
    description: fieldDescription(
      CLAUDE_SESSION_RETENTION_SETTING_ID,
      'Set how long Claude keeps local session transcripts on your machines.',
    ),
    schema: claudeSessionRetentionSettingJsonSchema(),
    default: null,
    presentation: { control: 'json', hidden: true },
  },
  {
    id: 'claudeDynamicModelProbeEnabled',
    title: fieldTitle('claudeDynamicModelProbeEnabled', 'Discover models dynamically'),
    description: fieldDescription(
      'claudeDynamicModelProbeEnabled',
      'Query Anthropic for the models available to the selected connected account or native Claude Code login.',
    ),
    schema: { type: 'boolean', description: 'Enable dynamic Claude model discovery' },
    default: true,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeUnifiedTerminalEnabled',
    title: fieldTitle('claudeUnifiedTerminalEnabled', 'Use unified terminal mode'),
    description: fieldDescription(
      'claudeUnifiedTerminalEnabled',
      'Keep Claude Code as the canonical terminal session and send supported Happier prompts into that session.',
    ),
    schema: { type: 'boolean', description: 'Enable Claude unified terminal runtime' },
    default: false,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: CLAUDE_CODE_MODE_SETTING_KEY,
    title: fieldTitle(CLAUDE_CODE_MODE_SETTING_KEY, 'Code Mode'),
    description: fieldDescription(
      CLAUDE_CODE_MODE_SETTING_KEY,
      "Claude writes one script that calls several tools, and you see each call inside it. Works in the unified terminal with Claude's own model services; a session keeps the mode it started with.",
    ),
    schema: { type: 'boolean', description: 'Enable Claude native Code Mode' },
    default: false,
    availability: { when: { fact: 'host.feature', operator: 'enabled', value: 'sessions.codeMode' } },
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeCodeIncludeInNativeHistory',
    title: fieldTitle('claudeCodeIncludeInNativeHistory', 'Show sessions in Claude Code'),
    description: fieldDescription(
      'claudeCodeIncludeInNativeHistory',
      'Use Happier attribution for new Claude sessions, including Agent SDK runs. Off keeps runtime defaults.',
    ),
    schema: { type: 'boolean', description: 'Use Happier attribution for Claude session history' },
    default: false,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeCodeExperimentalAgentTeamsEnabled',
    title: fieldTitle('claudeCodeExperimentalAgentTeamsEnabled', 'Force-enable Agent Teams'),
    description: fieldDescription(
      'claudeCodeExperimentalAgentTeamsEnabled',
      'Enable Claude Code experimental Agent Teams (agent swarm) in all Claude sessions started by Happier.',
    ),
    schema: { type: 'boolean', description: 'Force-enable Claude experimental agent teams' },
    default: false,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeUnifiedTerminalHost',
    title: fieldTitle('claudeUnifiedTerminalHost', 'Terminal host'),
    description: fieldDescription(
      'claudeUnifiedTerminalHost',
      'Choose which terminal multiplexer Happier uses for unified Claude sessions.',
    ),
    schema: {
      type: 'string',
      description: 'Claude unified terminal host adapter preference',
      enum: [...CLAUDE_UNIFIED_TERMINAL_HOSTS],
    },
    default: 'auto',
    analytics: ENUM_ANALYTICS,
    presentation: {
      control: 'select',
      options: [
        option('claudeUnifiedTerminalHost', 'auto', 'Auto', 'Prefer the best supported host on this machine.'),
        option('claudeUnifiedTerminalHost', 'tmux', 'tmux', 'Use tmux when it is available.'),
        option('claudeUnifiedTerminalHost', 'zellij', 'Zellij', 'Use Zellij when it is available and supported.'),
        option('claudeUnifiedTerminalHost', 'herdr', 'Herdr', 'Use Herdr for terminal sessions on this machine.'),
      ],
    },
  },
  {
    id: 'claudeUnifiedTerminalResumeChoice',
    title: fieldTitle('claudeUnifiedTerminalResumeChoice', 'Large-session resume'),
    description: fieldDescription(
      'claudeUnifiedTerminalResumeChoice',
      'Choose how Happier responds when Claude asks how to resume a large session.',
    ),
    schema: {
      type: 'string',
      description: 'Default action for Claude heavy-session resume choice prompts',
      enum: [...CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICES],
    },
    default: DEFAULT_CLAUDE_UNIFIED_TERMINAL_RESUME_CHOICE,
    analytics: ENUM_ANALYTICS,
    presentation: {
      control: 'select',
      options: [
        option('claudeUnifiedTerminalResumeChoice', 'ask_every_time', 'Ask every time', 'Show a user action in the session whenever Claude asks.'),
        option('claudeUnifiedTerminalResumeChoice', 'resume_from_summary', 'Resume from summary', "Use Claude's summary so large sessions resume faster."),
        option('claudeUnifiedTerminalResumeChoice', 'resume_full_session', 'Resume full session', 'Load the full session context when Claude offers the choice.'),
      ],
    },
  },
  {
    id: 'claudeUnifiedTerminalQuestionResponseLocation',
    title: fieldTitle('claudeUnifiedTerminalQuestionResponseLocation', 'Answer questions'),
    description: fieldDescription('claudeUnifiedTerminalQuestionResponseLocation', 'Choose where to answer questions during unified terminal sessions.'),
    schema: { type: 'string', enum: [...CLAUDE_UNIFIED_TERMINAL_RESPONSE_LOCATIONS] },
    default: 'app_and_terminal',
    analytics: ENUM_ANALYTICS,
    presentation: {
      control: 'select',
      options: [
        option('claudeUnifiedTerminalQuestionResponseLocation', 'app_and_terminal', 'App and terminal', 'Respond in the Happier app or Claude Code terminal.'),
        option('claudeUnifiedTerminalQuestionResponseLocation', 'app_only', 'App prompts', 'Use the existing app request flow. Claude may still accept responses in its terminal.'),
        option('claudeUnifiedTerminalQuestionResponseLocation', 'terminal_only', 'Terminal only', 'Respond in the Claude Code terminal.'),
      ],
    },
  },
  {
    id: 'claudeUnifiedTerminalPermissionResponseLocation',
    title: fieldTitle('claudeUnifiedTerminalPermissionResponseLocation', 'Approve permission requests'),
    description: fieldDescription('claudeUnifiedTerminalPermissionResponseLocation', 'Choose where to approve permission requests during unified terminal sessions.'),
    schema: { type: 'string', enum: [...CLAUDE_UNIFIED_TERMINAL_RESPONSE_LOCATIONS] },
    default: 'app_and_terminal',
    analytics: ENUM_ANALYTICS,
    presentation: {
      control: 'select',
      options: [
        option('claudeUnifiedTerminalPermissionResponseLocation', 'app_and_terminal', 'App and terminal', 'Respond in the Happier app or Claude Code terminal.'),
        option('claudeUnifiedTerminalPermissionResponseLocation', 'app_only', 'App prompts', 'Use the existing app request flow. Claude may still accept responses in its terminal.'),
        option('claudeUnifiedTerminalPermissionResponseLocation', 'terminal_only', 'Terminal only', 'Respond in the Claude Code terminal.'),
      ],
    },
  },
  {
    id: 'claudeUnifiedTerminalWorkspaceTrust',
    title: fieldTitle('claudeUnifiedTerminalWorkspaceTrust', 'Workspace trust'),
    description: fieldDescription(
      'claudeUnifiedTerminalWorkspaceTrust',
      'Choose how Happier responds when Claude asks whether to trust a workspace.',
    ),
    schema: {
      type: 'string',
      description: 'Default action for Claude workspace trust prompts opened by Happier',
      enum: [...CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICIES],
    },
    default: DEFAULT_CLAUDE_UNIFIED_TERMINAL_WORKSPACE_TRUST_POLICY,
    analytics: ENUM_ANALYTICS,
    presentation: {
      control: 'select',
      options: [
        option('claudeUnifiedTerminalWorkspaceTrust', 'ask_every_time', 'Ask every time', 'Show the exact workspace trust question in the session.'),
        option('claudeUnifiedTerminalWorkspaceTrust', 'always_trust_happier_workspaces', 'Always trust Happier workspaces', 'Trust the current recaptured Claude prompt for workspaces opened by Happier.'),
        option('claudeUnifiedTerminalWorkspaceTrust', 'always_reject_happier_workspaces', 'Always reject Happier workspaces', 'Reject the current recaptured Claude prompt for workspaces opened by Happier.'),
      ],
    },
  },
  {
    id: 'claudeRemoteSettingSources',
    title: fieldTitle('claudeRemoteSettingSources', 'Legacy setting sources'),
    description: fieldDescription('claudeRemoteSettingSources', 'Legacy Claude settings source mode.'),
    schema: {
      type: 'string',
      description: 'Legacy Claude settings source mode',
      enum: ['project', 'user_project', 'none'],
    },
    default: 'user_project',
    presentation: {
      control: 'select',
      options: [
        option('claudeRemoteSettingSources', 'project', 'Project', 'Load project settings only.'),
        option('claudeRemoteSettingSources', 'user_project', 'User and project', 'Load user and project settings.'),
        option('claudeRemoteSettingSources', 'none', 'None', 'Do not load Claude settings.'),
      ],
    },
  },
  {
    id: CLAUDE_YOLO_REMOVAL_SAFETY_POLICY_SETTING_KEY,
    title: fieldTitle(CLAUDE_YOLO_REMOVAL_SAFETY_POLICY_SETTING_KEY, 'File removal safety checks'),
    description: fieldDescription(
      CLAUDE_YOLO_REMOVAL_SAFETY_POLICY_SETTING_KEY,
      'Applies when Happier recognizes a Claude file removal safety check in a YOLO session using the Agent SDK.',
    ),
    schema: { type: 'string', enum: CLAUDE_YOLO_REMOVAL_SAFETY_POLICIES.map(({ value }) => value) },
    default: DEFAULT_CLAUDE_YOLO_REMOVAL_SAFETY_POLICY,
    presentation: {
      control: 'select',
      options: CLAUDE_YOLO_REMOVAL_SAFETY_POLICIES.map(({ value, title, description }) => (
        option(CLAUDE_YOLO_REMOVAL_SAFETY_POLICY_SETTING_KEY, value, title, description)
      )),
    },
  },
  {
    id: 'claudeRemoteSettingSourcesV2',
    title: fieldTitle('claudeRemoteSettingSourcesV2', 'Setting sources'),
    description: fieldDescription('claudeRemoteSettingSourcesV2', 'Controls which Claude settings are loaded.'),
    schema: {
      type: 'array',
      description: 'Claude settings sources',
      items: { type: 'string', enum: [...CLAUDE_SETTING_SOURCES_V2] },
      maxItems: 3,
    },
    default: [...CLAUDE_SETTING_SOURCES_V2],
    analytics: ENUM_ARRAY_ANALYTICS,
    presentation: {
      control: 'multiSelect',
      options: [
        option('claudeRemoteSettingSourcesV2', 'user', 'User', 'Loads user-global Claude config.'),
        option('claudeRemoteSettingSourcesV2', 'project', 'Project', 'Loads repo settings (including CLAUDE.md).'),
        option('claudeRemoteSettingSourcesV2', 'local', 'Local', 'Loads local-only overrides.'),
      ],
    },
  },
  {
    id: 'claudeLocalPermissionBridgeEnabled',
    title: fieldTitle('claudeLocalPermissionBridgeEnabled', 'Experimental: local permission bridge'),
    description: fieldDescription(
      'claudeLocalPermissionBridgeEnabled',
      'Forward permission prompts from classic local Claude sessions to Happier.',
    ),
    schema: { type: 'boolean', description: 'Enable local Claude permission bridge' },
    default: true,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeLocalPermissionBridgeWaitIndefinitely',
    title: fieldTitle('claudeLocalPermissionBridgeWaitIndefinitely', 'Keep requests open until answered'),
    description: fieldDescription(
      'claudeLocalPermissionBridgeWaitIndefinitely',
      'When enabled, Happier keeps Claude local permission requests pending until you approve or deny them from the app UI.',
    ),
    schema: { type: 'boolean', description: 'Keep local permission requests open until the user responds' },
    default: true,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeLocalPermissionBridgeTimeoutSeconds',
    title: fieldTitle('claudeLocalPermissionBridgeTimeoutSeconds', 'Optional permission timeout (seconds)'),
    description: fieldDescription(
      'claudeLocalPermissionBridgeTimeoutSeconds',
      "Only used when indefinite waiting is turned off. After this delay, Happier falls back to Claude’s terminal prompt.",
    ),
    schema: {
      type: 'integer',
      description: 'Local permission bridge timeout in seconds',
      minimum: 1,
    },
    default: 600,
    presentation: {
      control: 'number',
      step: 30,
      placeholder: { key: 'common.default', fallback: 'Default' },
    },
  },
  {
    // Keep the 0.2 preference readable for predecessor compatibility.
    id: 'claudeRemoteEnableFileCheckpointing',
    title: { key: 'plugins.claude.text.legacyClaudeFileCheckpointingPreference', fallback: 'Legacy Claude file checkpointing preference' },
    schema: { type: 'boolean' },
    default: false,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { hidden: true },
  },
  {
    id: CLAUDE_IDLE_RELEASE_ENABLED_SETTING_KEY,
    title: fieldTitle(CLAUDE_IDLE_RELEASE_ENABLED_SETTING_KEY, 'Release idle Claude processes'),
    description: fieldDescription(CLAUDE_IDLE_RELEASE_ENABLED_SETTING_KEY, 'Free memory after a quiet period. Off by default.'),
    schema: { type: 'boolean', description: 'End idle Claude processes and resume the same conversation on the next prompt' },
    default: false,
    presentation: { control: 'switch' },
  },
  {
    id: CLAUDE_IDLE_RELEASE_TIMEOUT_SETTING_KEY,
    title: fieldTitle(CLAUDE_IDLE_RELEASE_TIMEOUT_SETTING_KEY, 'Idle after (minutes)'),
    description: fieldDescription(CLAUDE_IDLE_RELEASE_TIMEOUT_SETTING_KEY, 'Choose how long an opted-in remote Claude session stays warm.'),
    schema: { type: 'integer', minimum: 1, maximum: MAX_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES, description: 'Idle minutes before a Claude process ends' },
    default: DEFAULT_CLAUDE_IDLE_RELEASE_TIMEOUT_MINUTES,
    presentation: { control: 'number', step: 5 },
  },
  {
    id: 'claudeRemoteMaxThinkingTokens',
    title: fieldTitle('claudeRemoteMaxThinkingTokens', 'Max thinking tokens'),
    description: fieldDescription(
      'claudeRemoteMaxThinkingTokens',
      "Limit Claude’s internal thinking budget (null = default).",
    ),
    schema: {
      description: 'Maximum Claude thinking tokens override',
      anyOf: [
        { type: 'integer', minimum: 1 },
        { type: 'null' },
      ],
    },
    default: null,
    presentation: {
      control: 'number',
      step: 100,
      placeholder: { key: 'common.default', fallback: 'Default' },
    },
  },
  {
    id: 'claudeRemoteDisableTodos',
    title: fieldTitle('claudeRemoteDisableTodos', 'Disable TODOs'),
    description: fieldDescription(
      'claudeRemoteDisableTodos',
      'Prevent Claude from creating TODO items in remote mode.',
    ),
    schema: { type: 'boolean', description: 'Disable TODO generation in Claude remote mode' },
    default: false,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeRemoteStrictMcpServerConfig',
    title: fieldTitle('claudeRemoteStrictMcpServerConfig', 'Strict MCP server config'),
    description: fieldDescription(
      'claudeRemoteStrictMcpServerConfig',
      'Fail if any MCP server config is invalid.',
    ),
    schema: { type: 'boolean', description: 'Fail if Claude MCP server config is invalid' },
    default: false,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeRemoteDebugEnabled',
    title: fieldTitle('claudeRemoteDebugEnabled', 'Debug mode'),
    description: fieldDescription(
      'claudeRemoteDebugEnabled',
      'Enables Claude Code debug logs (same as passing --debug).',
    ),
    schema: { type: 'boolean', description: 'Enable Claude Code debug mode (remote)' },
    default: false,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeRemoteVerboseEnabled',
    title: fieldTitle('claudeRemoteVerboseEnabled', 'Verbose'),
    description: fieldDescription(
      'claudeRemoteVerboseEnabled',
      'Enables verbose logging (same as passing --verbose).',
    ),
    schema: { type: 'boolean', description: 'Enable Claude Code verbose logging (remote)' },
    default: false,
    analytics: BOOLEAN_ANALYTICS,
    presentation: { control: 'switch' },
  },
  {
    id: 'claudeRemoteDebugCategories',
    title: fieldTitle('claudeRemoteDebugCategories', 'Debug categories'),
    description: fieldDescription(
      'claudeRemoteDebugCategories',
      'Optional debug category filter. When empty, Claude logs all debug categories.',
    ),
    schema: {
      type: 'array',
      description: 'Claude Code debug categories filter (remote)',
      items: { type: 'string', enum: [...CLAUDE_REMOTE_DEBUG_CATEGORIES] },
      maxItems: 5,
    },
    default: [],
    analytics: ENUM_ARRAY_ANALYTICS,
    presentation: {
      control: 'multiSelect',
      options: [
        option('claudeRemoteDebugCategories', 'api', 'API', 'HTTP/API requests and responses.'),
        option('claudeRemoteDebugCategories', 'mcp', 'MCP', 'MCP server connections and tool traffic.'),
        option('claudeRemoteDebugCategories', 'hooks', 'Hooks', 'Hook lifecycle and hook command execution.'),
        option('claudeRemoteDebugCategories', 'file', 'Files', 'Filesystem operations and file helpers.'),
        option('claudeRemoteDebugCategories', '1p', '1p', 'First-party internal debug category.'),
      ],
    },
  },
  {
    id: 'claudeRemoteAdvancedOptionsJson',
    title: fieldTitle('claudeRemoteAdvancedOptionsJson', 'Advanced options (JSON)'),
    description: fieldDescription(
      'claudeRemoteAdvancedOptionsJson',
      'Power-user Agent SDK overrides (validated client-side).',
    ),
    schema: {
      type: 'string',
      description: 'Advanced Claude remote options JSON',
      maxLength: MAX_CLAUDE_REMOTE_ADVANCED_OPTIONS_JSON_CHARS,
    },
    default: '',
    analytics: JSON_OBJECT_PRESENCE_ANALYTICS,
    presentation: { control: 'json' },
  },
] satisfies PluginSettingsContribution['fields'];

export const CLAUDE_AGENT_SETTINGS_CONTRIBUTION = {
  id: 'agent-settings',
  version: 1,
  title: { key: 'settingsAgents.plugins.claude.title', fallback: 'Claude (remote)' },
  target: { kind: 'agent', agent: 'claude' },
  scope: 'account',
  fields: CLAUDE_AGENT_SETTINGS_FIELDS,
  presentation: {
    icon: { ionName: 'sparkle', color: { kind: 'theme', token: 'orange' } },
    subagentSections: [
      {
        id: 'claude-teams',
        title: {
          key: 'subAgentGuidance.settings.agents.claude.title',
          fallback: 'Claude team agents',
        },
        description: {
          key: 'subAgentGuidance.settings.agents.claude.footer',
          fallback: 'Agent-specific subagent behavior stays owned by the agent settings screen.',
        },
        items: [
          {
            id: 'claude-teams-agent-settings',
            title: {
              key: 'subAgentGuidance.settings.agents.claude.openTitle',
              fallback: 'Claude subagent options',
            },
            description: {
              key: 'subAgentGuidance.settings.agents.claude.openSubtitle',
              fallback: 'Manage Agent Teams and other Claude-specific subagent behavior.',
            },
            iconIonName: 'sparkle',
          },
        ],
      },
    ],
    sections: [
      {
        id: 'claude-code-experiments',
        title: {
          key: 'settingsAgents.plugins.claude.sections.claudeCodeExperiments.title',
          fallback: 'Claude Code experiments',
        },
        description: {
          key: 'settingsAgents.plugins.claude.sections.claudeCodeExperiments.footer',
          fallback: 'These settings apply to both local Claude (terminal) and remote Claude (Agent SDK) sessions started by Happier.',
        },
        fields: [
          'claudeCodeIncludeInNativeHistory',
          'claudeCodeExperimentalAgentTeamsEnabled',
        ],
      },
      {
        id: 'claude-remote-sdk',
        title: {
          key: 'settingsAgents.plugins.claude.sections.claudeRemoteSdk.title',
          fallback: 'Claude Agent SDK (remote mode)',
        },
        description: {
          key: 'settingsAgents.plugins.claude.sections.claudeRemoteSdk.footer',
          fallback: 'Remote mode runs Claude on your machine, but controlled from the Happier UI. Local mode is the Claude Code TUI in your terminal. These settings affect remote mode only.',
        },
        fields: [
          'claudeDynamicModelProbeEnabled',
          CLAUDE_YOLO_REMOVAL_SAFETY_POLICY_SETTING_KEY,
          'claudeRemoteDebugEnabled',
          'claudeRemoteVerboseEnabled',
          'claudeRemoteDebugCategories',
          'claudeRemoteAdvancedOptionsJson',
          'claudeRemoteSettingSourcesV2',
          'claudeLocalPermissionBridgeEnabled',
          'claudeLocalPermissionBridgeWaitIndefinitely',
          'claudeLocalPermissionBridgeTimeoutSeconds',
          'claudeRemoteMaxThinkingTokens',
          'claudeRemoteDisableTodos',
          'claudeRemoteStrictMcpServerConfig',
        ],
      },
      {
        id: 'claude-idle-reclaim',
        title: { key: 'settingsAgents.plugins.claude.sections.claudeIdleReclaim.title', fallback: 'Idle sessions' },
        description: {
          key: 'settingsAgents.plugins.claude.sections.claudeIdleReclaim.footer',
          fallback: 'Your next prompt resumes the same Claude session and may take a little longer. In-memory state is released. Background tasks, scheduled work, goals and teams keep it running. Unified terminal sessions stay running.',
        },
        fields: [CLAUDE_IDLE_RELEASE_ENABLED_SETTING_KEY, CLAUDE_IDLE_RELEASE_TIMEOUT_SETTING_KEY],
      },
      {
        id: 'claude-unified-terminal',
        title: {
          key: 'settingsAgents.plugins.claude.sections.claudeUnifiedTerminal.title',
          fallback: 'Claude unified terminal',
        },
        description: {
          key: 'settingsAgents.plugins.claude.sections.claudeUnifiedTerminal.footer',
          fallback: 'Runs Claude Code in a terminal-hosted session and lets Happier deliver supported prompts through the terminal host.',
        },
        fields: [
          'claudeUnifiedTerminalEnabled',
          CLAUDE_CODE_MODE_SETTING_KEY,
          'claudeUnifiedTerminalHost',
          'claudeUnifiedTerminalResumeChoice',
          'claudeUnifiedTerminalQuestionResponseLocation',
          'claudeUnifiedTerminalPermissionResponseLocation',
          'claudeUnifiedTerminalWorkspaceTrust',
        ],
      },
    ],
  },
} satisfies PluginSettingsContribution;

type ClaudeSettingsDefaults = Record<typeof CLAUDE_SESSION_RETENTION_SETTING_ID, ClaudeSessionRetentionPolicyV1 | null> & {
  claudeDynamicModelProbeEnabled: boolean;
  claudeCodeExperimentalAgentTeamsEnabled: boolean;
  claudeCodeIncludeInNativeHistory: boolean;
  claudeUnifiedTerminalEnabled: boolean;
  claudeCodeModeEnabled: boolean;
  claudeUnifiedTerminalHost: ClaudeUnifiedTerminalHost;
  claudeUnifiedTerminalResumeChoice: ClaudeUnifiedTerminalResumeChoice;
  claudeUnifiedTerminalQuestionResponseLocation: ClaudeUnifiedTerminalResponseLocation;
  claudeUnifiedTerminalPermissionResponseLocation: ClaudeUnifiedTerminalResponseLocation;
  claudeUnifiedTerminalWorkspaceTrust: ClaudeUnifiedTerminalWorkspaceTrustPolicy;
  [CLAUDE_YOLO_REMOVAL_SAFETY_POLICY_SETTING_KEY]: ClaudeYoloRemovalSafetyPolicy;
  claudeRemoteSettingSources: 'project' | 'user_project' | 'none';
  claudeRemoteSettingSourcesV2: ClaudeSettingSourceV2[];
  claudeLocalPermissionBridgeEnabled: boolean;
  claudeLocalPermissionBridgeWaitIndefinitely: boolean;
  claudeLocalPermissionBridgeTimeoutSeconds: number;
  claudeRemoteEnableFileCheckpointing: boolean;
  claudeRemoteIdleReclaimEnabled: boolean;
  claudeRemoteIdleReclaimTimeoutMinutes: number;
  claudeRemoteMaxThinkingTokens: number | null;
  claudeRemoteDisableTodos: boolean;
  claudeRemoteStrictMcpServerConfig: boolean;
  claudeRemoteDebugEnabled: boolean;
  claudeRemoteVerboseEnabled: boolean;
  claudeRemoteDebugCategories: ClaudeRemoteDebugCategory[];
  claudeRemoteAdvancedOptionsJson: string;
};

function deriveSettingsDefaults<T extends object>(
  fields: readonly { id: string; default?: unknown }[],
): T {
  const defaults: Record<string, unknown> = {};
  fields.forEach((field) => {
    defaults[field.id] = field.default;
  });
  return Object.assign({} as T, defaults);
}

export const CLAUDE_REMOTE_AGENT_SETTINGS_DEFAULTS = deriveSettingsDefaults<ClaudeSettingsDefaults>(
  CLAUDE_AGENT_SETTINGS_CONTRIBUTION.fields,
);
