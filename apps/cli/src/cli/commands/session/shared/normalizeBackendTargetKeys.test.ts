import { describe, expect, it } from 'vitest';

import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { normalizeSessionCreateSpawnRequest } from '../create/normalizeSessionCreateSpawnRequest';
import { parseSessionCreateSpawnOptions } from '../create/parseSessionCreateSpawnOptions';
import {
  hasBackendTargetSelectionFromCsv,
  normalizeBackendTargetKeysFromCsv,
} from './normalizeBackendTargetKeys';

describe('normalizeBackendTargetKeysFromCsv', () => {
  it('keeps ordinary provider shorthands on legacy agent keys', () => {
    expect(normalizeBackendTargetKeysFromCsv('codex')).toEqual(['agent:codex']);
  });

  it('authors the same native Antigravity launch from its shorthand and qualified selector', async () => {
    const identity = { pluginId: 'happier.agent.antigravity', localId: 'antigravity' };
    const deps = { activeServerId: 'home', defaultAgentId: 'claude', now: () => 1, readMachineIdForHome: async () => null, readAgentDefinitions: () => [...readAgentCatalogSnapshot().agentDefinitionsById.values()] };
    const launch = async (flag: string, selector: string) => {
      const { spawnRequest } = parseSessionCreateSpawnOptions([
        'create', flag, selector, '--path', '/work', '--machine-id', 'machine',
        '--provider-connection', 'native', '--model', 'default',
      ]);
      return (await normalizeSessionCreateSpawnRequest(spawnRequest, deps)).input;
    };
    const qualified = await launch('--backend', 'agent:happier.agent.antigravity/antigravity');
    expect(qualified.agentTarget).toEqual({ kind: 'agent', identity });
    expect(await launch('--agent', 'antigravity')).toEqual(qualified);
  });

  it('preserves explicit V2 backend target keys', () => {
    expect(normalizeBackendTargetKeysFromCsv('agent:happier.agent.opencode/opencode')).toEqual(['agent:happier.agent.opencode/opencode']);
    expect(normalizeBackendTargetKeysFromCsv('backend:plugin-review-bot')).toEqual(['backend:plugin-review-bot']);
    const configured = 'agent:happier.agent.custom-acp/custom-acp:definition:antigravity';
    expect(normalizeBackendTargetKeysFromCsv(configured)).toEqual([configured]);
  });

  it('does not treat separator-only values as a backend selection', () => {
    expect(hasBackendTargetSelectionFromCsv(' , , ')).toBe(false);
  });
});
