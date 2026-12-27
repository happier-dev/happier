import type { AgentId } from './types.js';
import { getProviderCliBinaryNames, getProviderCliRuntimeSpec } from './providers/providerCliRuntime.js';

export type AgentAuthProbeParser =
  | 'unknown'
  | 'claudeCredentialsFile'
  | 'codexLoginStatus'
  | 'geminiCredentialFiles'
  | 'opencodeAuthList'
  | 'piEnvOnly'
  | 'copilotGhAuth'
  | 'kiroWhoamiJson'
  | 'cursorAboutJson'
  | 'credentialSourceJson'
  | 'devinAuthStatus';

export type AgentAuthProbeBackgroundChecks = 'safe' | 'manual_only';

export type AgentAuthProbeConfig = Readonly<{
  agentId: AgentId;
  binaryNames: ReadonlyArray<string>;
  statusCommand: ReadonlyArray<string> | null;
  parser: AgentAuthProbeParser;
  backgroundChecks: AgentAuthProbeBackgroundChecks;
  envVars?: ReadonlyArray<string>;
  credentialPaths?: ReadonlyArray<string>;
  jsonStatus?: Readonly<{
    discriminator: Readonly<{ field: string; value: string }>;
    sourceField: string;
    requiredBooleanFields: ReadonlyArray<string>;
    expiredField: string;
    missingSource: string;
    unconfiguredSource: string;
    methods: ReadonlyArray<Readonly<{
      source: string | RegExp;
      method: 'api_key_env' | 'auth_token_env' | 'oauth_cli' | 'config_file' | 'unknown';
    }>>;
  }>;
}>;

export const AGENT_AUTH_PROBE_CONFIG: Readonly<Record<AgentId, AgentAuthProbeConfig>> = Object.freeze({
  claude: {
    agentId: 'claude',
    binaryNames: [getProviderCliRuntimeSpec('claude').binaryName],
    statusCommand: null,
    parser: 'claudeCredentialsFile',
    backgroundChecks: 'safe',
    envVars: ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'],
    credentialPaths: ['~/.claude/.credentials.json', '~/.claude/.claude.json'],
  },
  codex: {
    agentId: 'codex',
    binaryNames: [getProviderCliRuntimeSpec('codex').binaryName],
    statusCommand: ['login', 'status'],
    parser: 'codexLoginStatus',
    backgroundChecks: 'safe',
    envVars: ['OPENAI_API_KEY', 'CODEX_API_KEY'],
    credentialPaths: ['~/.codex/auth.json'],
  },
  opencode: {
    agentId: 'opencode',
    binaryNames: [getProviderCliRuntimeSpec('opencode').binaryName],
    statusCommand: ['auth', 'list'],
    parser: 'opencodeAuthList',
    backgroundChecks: 'safe',
  },
  gemini: {
    agentId: 'gemini',
    binaryNames: [getProviderCliRuntimeSpec('gemini').binaryName],
    statusCommand: null,
    parser: 'geminiCredentialFiles',
    backgroundChecks: 'safe',
    envVars: ['GEMINI_API_KEY', 'GOOGLE_API_KEY'],
    credentialPaths: [
      '~/.gemini/oauth_creds.json',
      '~/.gemini/config.json',
      '~/.config/gemini/config.json',
      '~/.gemini/auth.json',
      '~/.config/gemini/auth.json',
      '~/.config/gcloud/application_default_credentials.json',
    ],
  },
  auggie: {
    agentId: 'auggie',
    binaryNames: [getProviderCliRuntimeSpec('auggie').binaryName],
    statusCommand: null,
    parser: 'unknown',
    backgroundChecks: 'safe',
  },
  qwen: {
    agentId: 'qwen',
    binaryNames: [getProviderCliRuntimeSpec('qwen').binaryName],
    statusCommand: null,
    parser: 'unknown',
    backgroundChecks: 'safe',
  },
  kimi: {
    agentId: 'kimi',
    binaryNames: [getProviderCliRuntimeSpec('kimi').binaryName],
    statusCommand: null,
    parser: 'unknown',
    backgroundChecks: 'safe',
  },
  kilo: {
    agentId: 'kilo',
    binaryNames: [getProviderCliRuntimeSpec('kilo').binaryName],
    statusCommand: null,
    parser: 'unknown',
    backgroundChecks: 'safe',
  },
  kiro: {
    agentId: 'kiro',
    binaryNames: [getProviderCliRuntimeSpec('kiro').binaryName],
    statusCommand: ['whoami', '--format', 'json'],
    parser: 'kiroWhoamiJson',
    backgroundChecks: 'manual_only',
  },
  devin: {
    agentId: 'devin',
    binaryNames: [getProviderCliRuntimeSpec('devin').binaryName],
    statusCommand: ['auth', 'status'],
    parser: 'devinAuthStatus',
    // The current CLI writes its log on startup, so do not invoke it as an ambient background probe.
    backgroundChecks: 'manual_only',
  },
  customAcp: {
    agentId: 'customAcp',
    binaryNames: [getProviderCliRuntimeSpec('customAcp').binaryName],
    statusCommand: null,
    parser: 'unknown',
    backgroundChecks: 'manual_only',
  },
  pi: {
    agentId: 'pi',
    binaryNames: [getProviderCliRuntimeSpec('pi').binaryName],
    statusCommand: null,
    parser: 'piEnvOnly',
    backgroundChecks: 'safe',
    envVars: ['OPENAI_API_KEY', 'ANTHROPIC_API_KEY'],
  },
  copilot: {
    agentId: 'copilot',
    binaryNames: [getProviderCliRuntimeSpec('copilot').binaryName],
    statusCommand: null,
    parser: 'copilotGhAuth',
    backgroundChecks: 'safe',
    envVars: ['COPILOT_GITHUB_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'],
    credentialPaths: ['~/.copilot/config.json'],
  },
  cursor: {
    agentId: 'cursor',
    binaryNames: getProviderCliBinaryNames('cursor'),
    statusCommand: ['about', '--format', 'json'],
    parser: 'cursorAboutJson',
    backgroundChecks: 'safe',
    envVars: ['CURSOR_API_KEY'],
  },
  grok: {
    agentId: 'grok',
    binaryNames: [getProviderCliRuntimeSpec('grok').binaryName],
    statusCommand: null,
    parser: 'unknown',
    backgroundChecks: 'safe',
    envVars: ['XAI_API_KEY'],
  },
  agy: {
    agentId: 'agy',
    binaryNames: [getProviderCliRuntimeSpec('agy').binaryName],
    statusCommand: null,
    parser: 'unknown',
    // Interactive `agy` auth is local-login backed; never probe it ambiently.
    // The managed ACP server surface stays separate from this CLI identity.
    backgroundChecks: 'manual_only',
  },
  fx: {
    agentId: 'fx',
    binaryNames: [getProviderCliRuntimeSpec('fx').binaryName],
    statusCommand: ['status', '--json'],
    parser: 'credentialSourceJson',
    backgroundChecks: 'manual_only',
    envVars: ['VERCEL_OIDC_TOKEN', 'AI_GATEWAY_API_KEY'],
    // FX 0.0.14 / 1a070af32cdf: output_contracts.zig StatusSnapshot.
    jsonStatus: {
      discriminator: { field: 'kind', value: 'status' },
      sourceField: 'auth',
      requiredBooleanFields: ['auth_refreshable'],
      expiredField: 'auth_expired',
      missingSource: 'missing',
      unconfiguredSource: 'host managed',
      methods: [
        { source: 'AI_GATEWAY_API_KEY', method: 'api_key_env' },
        { source: 'VERCEL_OIDC_TOKEN', method: 'auth_token_env' },
        { source: 'fx login', method: 'oauth_cli' },
        { source: 'Codex subscription', method: 'oauth_cli' },
        { source: 'Grok subscription', method: 'oauth_cli' },
        { source: /^stored API key \([^\r\n]+\)$/u, method: 'unknown' },
        { source: 'configured provider', method: 'config_file' },
      ],
    },
  },
  droid: {
    agentId: 'droid',
    binaryNames: [getProviderCliRuntimeSpec('droid').binaryName],
    statusCommand: null,
    parser: 'unknown',
    backgroundChecks: 'manual_only',
    envVars: ['FACTORY_API_KEY'],
  },
  codebuddy: {
    agentId: 'codebuddy',
    binaryNames: [getProviderCliRuntimeSpec('codebuddy').binaryName],
    statusCommand: null,
    parser: 'unknown',
    backgroundChecks: 'manual_only',
    envVars: ['CODEBUDDY_API_KEY'],
  },
  goose: {
    agentId: 'goose',
    binaryNames: [getProviderCliRuntimeSpec('goose').binaryName],
    // goose stores its provider choice and credentials through `goose configure`
    // (config file plus keyring); it has no non-interactive status command.
    statusCommand: null,
    parser: 'unknown',
    backgroundChecks: 'manual_only',
  },
});

export function getAgentAuthProbeConfig(
  agentId: AgentId,
  processEnv: NodeJS.ProcessEnv = process.env,
): AgentAuthProbeConfig {
  const config = AGENT_AUTH_PROBE_CONFIG[agentId];
  return {
    ...config,
    binaryNames: getProviderCliBinaryNames(agentId, processEnv),
  };
}

export function isAgentAuthProbeSafeForBackgroundChecks(agentId: AgentId): boolean {
  return getAgentAuthProbeConfig(agentId).backgroundChecks === 'safe';
}
