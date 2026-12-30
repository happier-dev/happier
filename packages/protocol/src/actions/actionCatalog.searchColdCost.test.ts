import { describe, expect, it, vi } from 'vitest';
import * as actionInputJsonSchema from './actionInputJsonSchema.js';
import { getActionSpec } from './actionSpecs.js';
import {
  readCachedActionSpecSearchText,
  searchActionDiscoveryDefinitionsForSurface,
  searchSerializedActionSpecsForSurface,
} from './actionCatalog.js';

describe('actionCatalog cold search cost contract and parity (W24-A)', () => {
  it('does not hydrate lazy inputHints/contextualDefaults or compile JSON schemas during non-empty search', () => {
    const unrelated = getActionSpec('teams.archive');
    const deferredHints = Object.getOwnPropertyDescriptor(unrelated, 'inputHints')?.get;
    const deferredContextualDefaults = Object.getOwnPropertyDescriptor(unrelated, 'contextualDefaults')?.get;
    expect(deferredHints).toBeTypeOf('function');
    expect(deferredContextualDefaults).toBeTypeOf('function');

    const toJsonSchemaSpy = vi.spyOn(actionInputJsonSchema, 'zodSchemaToJsonSchemaObject');
    try {
      const mcpResults = searchSerializedActionSpecsForSurface({
        surface: 'mcp',
        query: 'goal',
        limit: 5,
        includeOutputSchema: false,
      });
      expect(mcpResults.map((row) => row.id)).toEqual(
        expect.arrayContaining(['session.goal.clear', 'session.goal.get', 'session.goal.set']),
      );
      expect(mcpResults.every((row) => row.inputHints === null)).toBe(true);
      expect(mcpResults.every((row) => row.outputSchema === undefined)).toBe(true);

      const discoveryResults = searchActionDiscoveryDefinitionsForSurface({
        surface: 'agent',
        query: 'read public profile background',
        limit: 5,
        includeOutputSchema: false,
      });
      expect(discoveryResults.map((row) => row.id)).toContain('settings.get');

      // Direct search text read on an unrelated spec stays lazy as well.
      const text = readCachedActionSpecSearchText(unrelated, 'mcp');
      expect(text).toContain('teams.archive');

      // Zero Zod -> JSON Schema projections during non-empty compact discovery search.
      expect(toJsonSchemaSpy).toHaveBeenCalledTimes(0);
      // Unrelated specs keep their lazy inputHints and contextualDefaults getters untouched.
      expect(Object.getOwnPropertyDescriptor(unrelated, 'inputHints')?.get).toBe(deferredHints);
      expect(Object.getOwnPropertyDescriptor(unrelated, 'contextualDefaults')?.get).toBe(deferredContextualDefaults);
    } finally {
      toJsonSchemaSpy.mockRestore();
    }
  });

  it.each([false, true])('uses Voice-specific input hints after or before picker discovery (Voice first: %s)', async voiceFirst => {
    vi.resetModules();
    const { getActionSpec: readSpec } = await import('./actionSpecs.js');
    const { readCachedActionSpecSearchText: readSearch, searchSerializedActionSpecsForSurface: search } =
      await import('./actionCatalog.js');
    const spawn = readSpec('session.spawn_new');
    const voiceField = 'spokenagentname spoken agent name';
    const inspectVoice = () => {
      expect(readSearch(spawn, 'voice')).toContain(voiceField);
      expect(search({ surface: 'voice', query: 'spokenAgentName', limit: 3 }).map(row => row.id))
        .toContain(spawn.id);
    };
    if (voiceFirst) inspectVoice();
    const picker = { surface: 'ui' as const, query: 'session' };
    search({ ...picker, purpose: 'automation' });
    search({ ...picker, purpose: 'workflow_step' });
    expect(readSearch(spawn)).not.toContain(voiceField);
    expect(readSearch(spawn, 'agent')).not.toContain(voiceField);
    if (!voiceFirst) inspectVoice();
  });

  it.each([
    ['agent', 'goal', 'session.goal.set'],
    ['mcp', 'goal', 'session.goal.get'],
    ['agent', 'read public profile background', 'settings.get'],
    ['agent', 'change public profile background', 'settings.set'],
    ['agent', 'switch public profile preset', 'widgets.area.layout.select'],
    ['agent', 'saved workflows', 'workflow.definition.list'],
    ['agent', 'starter workflow templates', 'workflow.starters.list'],
    ['agent', 'eligible trigger events', 'workflow.events.list'],
    ['agent', 'Home Boards', 'boards.list'],
    ['mcp', 'session.spawn_new', 'session.spawn_new'],
    ['api', 'session.message.send', 'session.message.send'],
    ['voice', 'deployments.environments.list', 'deployments.environments.list'],
  ] as const)('preserves search match parity on %s for "%s" -> %s', (surface, query, expectedId) => {
    const results = searchSerializedActionSpecsForSurface({
      surface,
      query,
      limit: 5,
      includeOutputSchema: false,
    });
    expect(results.map((row) => row.id)).toContain(expectedId);
  });
});
