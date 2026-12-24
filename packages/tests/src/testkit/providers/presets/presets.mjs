import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../../..');

/** Every Agent engine's specification: the engine plugins first, then the test-only variants. */
export function listProviderSpecFiles(rootDir = REPO_ROOT) {
  return [
    { baseDir: join(rootDir, 'packages', 'plugins'), e2ePath: ['src', 'agent', 'e2e'] },
    { baseDir: join(rootDir, 'packages', 'tests', 'fixtures', 'cli-backends'), e2ePath: ['e2e'] },
  ].flatMap(({ baseDir, e2ePath }) => (existsSync(baseDir) ? readdirSync(baseDir, { withFileTypes: true }) : [])
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ entryName: entry.name, e2eDir: join(baseDir, entry.name, ...e2ePath) }))
    .map((entry) => ({ ...entry, specPath: join(entry.e2eDir, 'providerSpec.json') }))
    .filter(({ specPath }) => existsSync(specPath)));
}

const PROVIDER_SPECS = listProviderSpecFiles().map(({ specPath }) => JSON.parse(readFileSync(specPath, 'utf8')));

export const PROVIDER_ENV_FLAG_BY_PRESET_ID = Object.freeze(
  Object.fromEntries(PROVIDER_SPECS.map((spec) => [spec.id, spec.enableEnvVar])),
);

export const PROVIDER_PRESET_IDS = Object.freeze(Object.keys(PROVIDER_ENV_FLAG_BY_PRESET_ID));
// Deterministic local ACP fixtures: selectable directly, but excluded from the real-provider aggregate lane.
export const STUB_PROVIDER_PRESET_IDS = Object.freeze(PROVIDER_PRESET_IDS.filter((id) => id.endsWith('_acp_stub')));
const AGGREGATE_PROVIDER_PRESET_IDS = Object.freeze(PROVIDER_PRESET_IDS.filter((id) => !STUB_PROVIDER_PRESET_IDS.includes(id)));
export const ACP_PROVIDER_PRESET_IDS = Object.freeze(
  PROVIDER_SPECS.filter((spec) => spec.protocol === 'acp').map((spec) => spec.id),
);

/**
 * The engines the environment asks for. `missing` names plugins whose flag is set although they
 * have no specification, so asking for them cannot pass as "nothing to do".
 */
export function resolveRequestedProviders(env) {
  const enabled = (flag) => (env[flag] ?? '').trim() === '1';
  const known = Object.values(PROVIDER_ENV_FLAG_BY_PRESET_ID);
  return {
    providerIds: PROVIDER_PRESET_IDS.filter((id) => enabled(PROVIDER_ENV_FLAG_BY_PRESET_ID[id])),
    missing: readdirSync(join(REPO_ROOT, 'packages', 'plugins')).filter((name) => {
      const flag = `HAPPIER_E2E_PROVIDER_${name.toUpperCase().replaceAll('-', '_')}`;
      return !known.includes(flag) && enabled(flag);
    }),
  };
}

/** `all`, one id, or a comma-separated list; null when any of them is unknown. */
export function resolveProviderPresetIds(id) {
  if (id === 'all') return [...AGGREGATE_PROVIDER_PRESET_IDS];
  if (typeof id !== 'string') return null;
  const ids = [...new Set(id.split(',').map((value) => value.trim()))];
  return ids.every((value) => PROVIDER_PRESET_IDS.includes(value)) ? ids : null;
}

export function parseMaxParallel(raw, fallback = 4) {
  const value = typeof raw === 'string' ? raw.trim() : '';
  if (!value) return fallback;
  if (!/^\d+$/.test(value)) return null;
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return null;
  return parsed;
}

/** Blank or unset is no filter. A malformed one is refused, never widened to every scenario. */
export function parseScenarioSelection(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  const ids = raw.split(',').map((value) => value.trim());
  if (ids.includes('')) throw new Error(`Malformed scenario filter: ${JSON.stringify(raw)}`);
  return ids;
}

export function isAcpOnlyScenarioSelection(scenarioIds) {
  return Array.isArray(scenarioIds) && scenarioIds.length > 0 && scenarioIds.every((id) => id.startsWith('acp_'));
}

export function filterProviderIdsForScenarioSelection(providerIds, scenarioSelectionRaw) {
  if (!Array.isArray(providerIds)) return [];

  const scenarioIds = parseScenarioSelection(scenarioSelectionRaw);
  if (!isAcpOnlyScenarioSelection(scenarioIds)) return [...providerIds];

  const filtered = providerIds.filter((providerId) => ACP_PROVIDER_PRESET_IDS.includes(providerId));
  return filtered.length > 0 ? filtered : [...providerIds];
}

export function resolveProviderRunPreset(id, tier) {
  const providerIds = resolveProviderPresetIds(id);
  if (!providerIds) return null;
  if (tier !== 'smoke' && tier !== 'extended') return null;

  const env = {
    HAPPIER_E2E_PROVIDERS: '1',
    HAPPIER_E2E_PROVIDER_SCENARIO_TIER: tier,
  };

  for (const envVar of Object.values(PROVIDER_ENV_FLAG_BY_PRESET_ID)) {
    env[envVar] = '0';
  }

  for (const providerId of providerIds) {
    const envVar = PROVIDER_ENV_FLAG_BY_PRESET_ID[providerId];
    if (envVar) {
      env[envVar] = '1';
    }
  }

  return {
    id,
    tier,
    title: `providers:${id}:${tier}`,
    env,
  };
}
