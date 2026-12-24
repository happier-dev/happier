import type { AgentExecutionRunOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { PluginActionDeclaration } from '@happier-dev/plugin-sdk/actions';
import { projectAnthropicNativeBasePath } from '@happier-dev/plugin-sdk/providers';

// A native panel shares its daemon's environment. The Review roster supplies
// one run per selected runner and owns account/member composition.
export const ROBOREV_PANEL_OPTION_HINT = {
  path: 'panel',
  title: { key: 'bundledPlugins.reviewPanels.text.panel', fallback: 'Panel' },
  widget: 'text',
  description: { key: 'bundledPlugins.reviewPanels.text.chooseOneRunnerPerReviewRosterEntry', fallback: 'The name of a panel this repository defines for roborev. Its reviewers share one sign-in. To choose an account for each reviewer, add panel members instead.' },
  disabledWhen: { op: 'truthy', path: 'reviewRunnerSelected' },
} satisfies NonNullable<PluginActionDeclaration['inputHints']>['fields'][number];

export const ROBOREV_EXPLICIT_RUNNER_REFUSAL = {
  option: ROBOREV_PANEL_OPTION_HINT.path,
  allowValue: 'none',
  code: 'roborev_panel_account_unsupported',
  message: ROBOREV_PANEL_OPTION_HINT.description.fallback,
} as const;

/** Translate the host's admitted materialization, never select or acquire credentials. */
export function roborevRunnerAccess(request: AgentExecutionRunOpenRequest, agent: string, panel: string) {
  const env = { ...request.launchEnvironment?.values };
  const binding = request.providerBinding;
  const materialization = binding?.materialization ?? request.runnerConnectedAccountMaterialization;
  const selectedAccount = Boolean(request.runnerConnectedAccountPurposes?.length);
  const unsupportedAccount = { status: 'unsupported' as const, code: 'roborev_runner_account_unsupported',
    message: 'The native reviewer cannot preserve this selected runner account. Choose another runner or account.' };
  const model = binding?.model.id ?? request.modelSelection?.modelId;
  if (!binding && request.modelSelection?.providerConnectionId) return {
    status: 'unsupported' as const, code: 'roborev_provider_materialization_missing',
    message: 'The selected Provider was not materialized. Repair the selected account and retry.',
  };
  // The host refuses explicit selections at admission. This also covers a
  // binding inherited or translated later, and callers with older hosts.
  if (panel !== ROBOREV_EXPLICIT_RUNNER_REFUSAL.allowValue && (binding || selectedAccount || request.runnerAgentTarget)) {
    const { code, message } = ROBOREV_EXPLICIT_RUNNER_REFUSAL;
    return { status: 'unsupported' as const, code, message };
  }
  if (selectedAccount && !materialization) return unsupportedAccount;
  if (!binding && !selectedAccount) return { status: 'ready' as const, env, model, config: '' };
  const unsupported = { status: 'unsupported' as const, code: 'roborev_provider_transport_unsupported',
    message: 'The native reviewer cannot preserve this selected runner credential transport. Choose another runner or account.' };
  const refusal = selectedAccount ? unsupportedAccount : unsupported;
  if (agent === 'codex') {
    if (materialization?.kind === 'configFile') {
      return { status: 'ready' as const, env, model, config: '[agent.codex]\nignore_review_user_config = false\n' };
    }
    if (materialization?.kind !== 'engineConfig') return refusal;
    const { modelProvider, config } = materialization.engineConfig;
    // The Codex owner produced this native config. Only translate its container
    // into roborev's supported passthrough table; secrets stay in the host env.
    if (typeof modelProvider !== 'string' || !config || typeof config !== 'object' || Array.isArray(config)) return refusal;
    return { status: 'ready' as const, env, model, config: '[agent.codex.config]\n'
      + `model_provider = ${JSON.stringify(modelProvider)}\n`
      + Object.entries(config).map(([key, value]) => `${key.split('.').map(part => JSON.stringify(part)).join('.')} = ${toml(value)}\n`).join('') };
  }
  if (agent === 'claude-code' && materialization?.kind === 'spawnEnv') {
    if (!binding) return env.CLAUDE_CODE_OAUTH_TOKEN && !env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN
      ? { status: 'ready' as const, env, model, config: '' } : unsupportedAccount;
    // A key for Anthropic itself reaches Claude only through RoboRev's own private settings file.
    if (env.ANTHROPIC_API_KEY && !env.ANTHROPIC_AUTH_TOKEN && !env.ANTHROPIC_CUSTOM_HEADERS && isAnthropicItself(binding.upstream.normalizedUrl)) {
      const { ANTHROPIC_API_KEY: key, ...rest } = env;
      return { status: 'ready' as const, env: rest, model, config: '', secretConfig: `anthropic_api_key = ${JSON.stringify(key)}\n` };
    }
    // v0.75.0 strips inherited Anthropic API keys and routing. Its explicit
    // model@URL route forwards only ROBOREV_CLAUDE_PROXY_TOKEN as bearer auth.
    if (!env.ANTHROPIC_AUTH_TOKEN || env.ANTHROPIC_API_KEY || env.ANTHROPIC_CUSTOM_HEADERS || !binding.upstream.normalizedUrl) return unsupported;
    return { status: 'ready' as const,
      env: { ...env, ROBOREV_CLAUDE_PROXY_TOKEN: env.ANTHROPIC_AUTH_TOKEN },
      model: `${model}@${binding.upstream.normalizedUrl}`, config: '' };
  }
  return refusal;
}

function isAnthropicItself(address: string | null | undefined): boolean {
  if (!address || !URL.canParse(address)) return false;
  const url = new URL(address);
  return url.origin === 'https://api.anthropic.com' && /^\/?$/u.test(projectAnthropicNativeBasePath(url.pathname));
}

function toml(value: JsonValue): string {
  if (value === null) throw new Error('roborev cannot encode a null native configuration value');
  if (Array.isArray(value)) return `[${value.map(toml).join(', ')}]`;
  if (typeof value === 'object') return `{ ${Object.entries(value).map(([key, field]) => `${JSON.stringify(key)} = ${toml(field)}`).join(', ')} }`;
  return JSON.stringify(value);
}
