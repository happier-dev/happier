import { homedir } from 'node:os';
import { join } from 'node:path';

import { AGENT_IDS, getAgentCliBinaryNames, getAgentCore, type AgentId } from '@happier-dev/agents';

import { resolveProviderModelOverride } from '../harness/commandArgs';

/** What the check's daemon must not take from the shell or from the fixture. */
export function realCliDaemonEnv(env: NodeJS.ProcessEnv) {
  return {
    // The fixture gives Claude an empty config folder; this check needs the one that is signed in.
    HAPPIER_CLAUDE_CONFIG_DIR: env.HAPPIER_CLAUDE_CONFIG_DIR ?? env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'),
    // The check covers the route a person gets without this setting.
    HAPPIER_CODEX_BACKEND_MODE: undefined,
    CODEX_BACKEND_MODE: undefined,
    HAPPIER_OPENCODE_BACKEND_MODE: undefined,
  };
}

/**
 * The model the check uses for each Agent when the environment names none.
 * `lowCostTier`: the first model the Agent's own list marks as low cost.
 * `agentDefault`: the Agent declares no cheap model, so its own default runs.
 */
type CheckModel = 'lowCostTier' | 'agentDefault' | Readonly<{ id: string }>;

export const REAL_CLI_CHECK_MODELS: Readonly<Partial<Record<AgentId, CheckModel>>> = {
  claude: 'lowCostTier',
  codex: 'lowCostTier',
  gemini: { id: 'gemini-2.5-flash-lite' },
  opencode: 'agentDefault',
  antigravity: 'agentDefault',
  grok: 'agentDefault',
  auggie: 'agentDefault',
  qwen: 'agentDefault',
  kimi: 'agentDefault',
  kilo: 'agentDefault',
  kiro: 'agentDefault',
  devin: 'agentDefault',
  fx: 'agentDefault',
  droid: 'agentDefault',
  codebuddy: 'agentDefault',
  cursor: 'agentDefault',
  ohMyPi: 'agentDefault',
  pi: 'agentDefault',
  copilot: 'agentDefault',
  muse: 'agentDefault',
};

/** How the person trusts a folder in this CLI, for one that refuses to start in a folder nobody trusted. */
export const TRUST_FOLDER_ARGS: Readonly<Partial<Record<AgentId, readonly string[]>>> = { cursor: ['--print', '--trust'] };

/** Every catalog Agent with its own CLI and a conversation that can be reopened. Review tools and custom ACP have neither. */
export function listRealCliAgentIds(): AgentId[] {
  return AGENT_IDS.filter((id) => getAgentCliBinaryNames(id).length > 0
    && getAgentCore(id).resume.vendorResume !== 'unsupported');
}

/** What `providers:run … check` asks for. Without the variable nothing is chosen and the check is skipped; an empty one is a mistake. */
export function readRealCliSelection(env: NodeJS.ProcessEnv) {
  const selection = env.HAPPIER_E2E_REAL_CLI_CHECK;
  if (selection === undefined) return null;
  const journeys = (['session', 'run'] as const).filter((journey) => (env.HAPPIER_E2E_REAL_CLI_JOURNEY ?? journey) === journey);
  if (journeys.length === 0) throw new Error('HAPPIER_E2E_REAL_CLI_JOURNEY is neither session nor run');
  return { chosen: selectRealCliAgentIds(selection), journeys, all: selection.trim() === 'all' };
}

/** `all`, or a comma-separated list of catalog Agent ids. */
export function selectRealCliAgentIds(selection: string): AgentId[] {
  const known = listRealCliAgentIds();
  const wanted = selection.split(',').map((id) => id.trim()).filter(Boolean);
  if (wanted.length === 1 && wanted[0] === 'all') return known;
  const unknown = wanted.filter((id) => !known.some((agentId) => agentId === id));
  if (wanted.length === 0 || unknown.length > 0) {
    throw new Error(`No such Agent for the real CLI check: ${unknown.join(', ') || '(none named)'}. Known: ${known.join(', ')}`);
  }
  return known.filter((id) => wanted.includes(id));
}

export async function resolveCheckModelId(params: Readonly<{
  agentId: AgentId;
  env: Readonly<Record<string, string | undefined>>;
  readModels: () => Promise<readonly Readonly<{ id: string; costTier?: unknown }>[]>;
}>): Promise<string | null> {
  const override = resolveProviderModelOverride({ providerId: params.agentId, env: params.env });
  if (override) return override;
  const model = REAL_CLI_CHECK_MODELS[params.agentId];
  if (!model) throw new Error(`${params.agentId} has no entry in REAL_CLI_CHECK_MODELS`);
  if (model === 'agentDefault') return null;
  if (model !== 'lowCostTier') return model.id;
  const cheap = (await params.readModels()).find((candidate) => candidate.costTier === 'low');
  if (!cheap) throw new Error(`${params.agentId} listed no low-cost model; name one with HAPPIER_E2E_PROVIDER_MODELS=${params.agentId}=<model>`);
  return cheap.id;
}
