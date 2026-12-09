import type { BundledAgentId } from './types.js';
import { AGENT_IDS } from './types.js';
import { AGENTS_CORE } from './manifest.js';
import { resolveLegacyConfiguredBackendCompatAgentIdFromFlavor } from './compat/legacyConfiguredBackend.js';

const CANONICAL_AGENT_ID_BY_NORMALIZED_FLAVOR: ReadonlyMap<string, BundledAgentId> = (() => {
  const map = new Map<string, BundledAgentId>();
  for (const id of AGENT_IDS) {
    map.set(id.toLowerCase(), id);
  }
  for (const id of AGENT_IDS) {
    const entry = AGENTS_CORE[id];
    const aliases = 'flavorAliases' in entry ? entry.flavorAliases ?? [] : [];
    for (const value of aliases) {
      const alias = value.trim().toLowerCase();
      if (alias.length > 0 && !map.has(alias)) {
        map.set(alias, id);
      }
    }
  }
  return map;
})();

function normalizeFlavor(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  return normalized.length > 0 ? normalized : null;
}

export function resolveCanonicalAgentIdFromFlavor(flavor: unknown): BundledAgentId | null {
  const normalized = normalizeFlavor(flavor);
  if (!normalized) {
    return null;
  }

  if (resolveLegacyConfiguredBackendCompatAgentIdFromFlavor(normalized)) {
    return null;
  }

  return CANONICAL_AGENT_ID_BY_NORMALIZED_FLAVOR.get(normalized) ?? null;
}

export function resolveAgentIdFromFlavor(flavor: unknown): BundledAgentId | null {
  return resolveCanonicalAgentIdFromFlavor(flavor);
}
