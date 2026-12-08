import { describe, expect, it } from 'vitest';

import { getActionSpec } from './actionSpecs.js';
import {
  searchActionDiscoveryDefinitionsForSurface,
  searchSerializedActionSpecsForSurface,
} from './actionCatalog.js';

describe('searchActionDiscoveryDefinitionsForSurface lazy inputHints', () => {
  it('does not hydrate lazy inputHints getters during empty-query UI automation or compact MCP discovery', () => {
    const unrelated = getActionSpec('teams.archive');
    const deferred = Object.getOwnPropertyDescriptor(unrelated, 'inputHints')?.get;
    expect(deferred).toBeTypeOf('function');

    const uiAutomation = searchActionDiscoveryDefinitionsForSurface({
      surface: 'ui',
      purpose: 'automation',
      query: '',
      limit: null,
      includeOutputSchema: false,
    });
    expect(uiAutomation.some((row) => row.id === 'teams.archive')).toBe(true);
    expect(uiAutomation.find((row) => row.id === 'teams.archive')?.inputHints).toBeNull();
    expect(Object.getOwnPropertyDescriptor(unrelated, 'inputHints')?.get).toBe(deferred);

    const mcpCompact = searchActionDiscoveryDefinitionsForSurface({
      surface: 'mcp',
      query: '',
      limit: 20,
      includeOutputSchema: false,
    });
    expect(mcpCompact.length).toBeGreaterThan(0);
    expect(mcpCompact.every((row) => row.inputHints === null)).toBe(true);
    expect(Object.getOwnPropertyDescriptor(unrelated, 'inputHints')?.get).toBe(deferred);

    // Non-compact purpose searches on MCP still return full inputHints when demanded.
    const [spawn] = searchSerializedActionSpecsForSurface({
      surface: 'mcp',
      purpose: 'automation',
      query: 'session.spawn_new',
      limit: 1,
    });
    expect(spawn?.id).toBe('session.spawn_new');
    expect(spawn?.inputHints?.fields.length).toBeGreaterThan(0);
  });
});
