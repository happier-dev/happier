import { describe, expect, it } from 'vitest';
import { performance } from 'node:perf_hooks';
import { ActionsSettingsV1Schema, type ActionId } from '@happier-dev/protocol';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { createHappierToolInventory, isBuiltInHappierToolAdmitted } from './listBuiltInHappierTools';
import { prepareHappierMcpToolInventory } from '@/mcp/server/registerHappierMcpBuiltInTools';
import { z } from 'zod/mini';
import { listActionSpecMcpToolBindings, getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { readCachedActionSpec } from '@happier-dev/protocol/actions/actionSpecNormalization';
import { getDefaultActionToolExposureMode } from '@happier-dev/protocol/actions/actionSurfaceAvailability';
import { SESSION_RUN_PROMPT_READ_ACTION_IDS_V1 } from '@happier-dev/protocol/sessions/messages/sessionInputPromptContextV1';
import { HAPPIER_BUILT_IN_TOOLS } from './catalog';
import { createActionToolCatalog, getActionToolIdForToolName, filterBuiltInToolsForSurface, isSessionToolsBootstrapAction, listPluginActionBackedTools } from './actionToolCatalog';

describe('native tool inventory cost', () => {
  it('keeps full-catalog exposure and name precedence without normalizing unrelated Actions for Agent startup', () => {
    const plugin: ProjectedPluginToolCatalogEntry = {
      toolId: 'acme.inventory/read', actionId: 'acme.inventory/actions/read', name: 'acme_read',
      title: 'Read', description: 'Read', inputSchema: { type: 'object', properties: {} },
      surfaces: ['agent', 'mcp', 'cli'], toolExposure: { agent: 'direct', mcp: 'direct', cli: 'direct' },
    };
    const pluginToolCatalog = [plugin, { ...plugin, name: 'discussion_get', toolId: 'acme.inventory/collision' }];
    const bindings = listActionSpecMcpToolBindings();
    const cold = bindings.filter(([, id]) => !readCachedActionSpec(id));
    const defaults = createHappierToolInventory({ surface: 'agent', pluginToolCatalog, actionsSettings: null });
    const materialized = cold.filter(([, id]) => readCachedActionSpec(id));
    expect(defaults.actionToolNameToId.get(plugin.name)).toBe(plugin.actionId);
    expect(defaults.actionToolNameToId.get('action_spec_get')).toBe('action.spec.get');
    expect(defaults.actionToolNameToId.has('discussion_get')).toBe(false);

    // Warm the full reference only after observing the real cold inventory.
    const catalog = createActionToolCatalog({ pluginToolCatalog });
    const all = [...HAPPIER_BUILT_IN_TOOLS, ...listPluginActionBackedTools({ pluginToolCatalog }, catalog)];
    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'discussion.get': { toolExposureModes: { agent: 'direct', mcp: 'direct' } },
      'discussion.list': { toolExposureModes: { agent: 'discoverable_only' } },
      'action.spec.get': { enabled: false },
    } });
    for (const surface of ['agent', 'mcp', 'cli', 'voice'] as const) {
      for (const actionsSettings of [null, settings]) {
        const params = { surface, actionsSettings, pluginToolCatalog, isActionEnabled: (id: ActionId) => !isSessionToolsBootstrapAction(id),
          requiredDirectActionIds: actionsSettings ? SESSION_RUN_PROMPT_READ_ACTION_IDS_V1 : [] };
        const expected = filterBuiltInToolsForSurface(all, params, catalog);
        const actual = createHappierToolInventory(params);
        expect(actual.tools.map(tool => [tool.name, tool.actionId])).toEqual(expected.map(tool => [tool.name, tool.actionId]));
        for (const name of ['discussion_get', 'action_spec_get', plugin.name]) {
          expect(isBuiltInHappierToolAdmitted(name, params)).toBe(expected.some(tool => tool.name === name));
        }
        if (surface === 'agent' && actionsSettings) {
          expect(actual.actionToolNameToId.get('discussion_get')).toBe('discussion.get');
          expect(actual.actionToolNameToId.has('discussion_list')).toBe(false);
          expect([...actual.actionToolNameToId.values()]).toContain('session.transcript.get');
          expect(actual.actionToolNameToId.has('action_spec_get')).toBe(false);
        }
      }
    }
    const unrelated = ([, id]: (typeof bindings)[number]) => id !== 'session.title.set'
      && getDefaultActionToolExposureMode(getActionSpec(id), 'agent') !== 'direct';
    expect(cold.some(unrelated)).toBe(true);
    console.info({ cold: cold.length, materialized: materialized.length, tools: defaults.tools.length });
    expect(materialized.filter(unrelated)).toHaveLength(0);
  });

  it.each(['agent', 'mcp'] as const)('keeps the Home identity binding and order without promoting the Team Action on %s', (surface) => {
    const name = 'teams_identity_connections_list';
    const home: ActionId = 'home.identity.connections.list';
    const team: ActionId = 'teams.identity.connections.list';
    const pluginToolCatalog: readonly ProjectedPluginToolCatalogEntry[] = [];
    const catalog = createActionToolCatalog({ pluginToolCatalog });
    for (const exposure of ['explicit', 'required', 'team', 'hidden'] as const) {
      const actionsSettings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
        'session.tags.list': { toolExposureModes: { [surface]: 'direct' } },
        ...(exposure === 'explicit' ? { [home]: { toolExposureModes: { [surface]: 'direct' } } } : {}),
        ...(exposure === 'team' ? { [team]: { toolExposureModes: { [surface]: 'direct' } } } : {}),
        ...(exposure === 'hidden' ? { [home]: { toolExposureModes: { [surface]: 'discoverable_only' } } } : {}),
      } });
      const params = { surface, pluginToolCatalog, actionsSettings, requiredDirectActionIds: exposure === 'required' || exposure === 'hidden' ? [home] : [],
        isActionEnabled: (id: ActionId) => !isSessionToolsBootstrapAction(id) };
      const expected = filterBuiltInToolsForSurface(HAPPIER_BUILT_IN_TOOLS, params, catalog);
      const winner = expected.find(tool => tool.name === name);
      const actual = createHappierToolInventory(params);
      expect(winner?.actionId).toBe(exposure === 'explicit' || (exposure === 'required' && surface === 'agent') ? home : undefined);
      expect(actual.actionToolNameToId.has('session_tags_list')).toBe(true);
      expect(actual.tools.map(tool => tool.name)).toEqual(expected.map(tool => tool.name));
      expect(actual.actionToolNameToId.get(name)).toBe(winner?.actionId);
      expect(actual.tools.find(tool => tool.name === name)?.inputSchema).toBe(winner?.inputSchema);
      expect(isBuiltInHappierToolAdmitted(name, params)).toBe(Boolean(winner));
    }
  });

  it('projects catalog replacement without retaining a previous inventory index', () => {
    const declaration: ProjectedPluginToolCatalogEntry = {
      toolId: 'acme.inventory/read', actionId: 'acme.inventory/actions/read', name: 'acme_read',
      toolExposure: { mcp: 'direct' },
      title: 'Read', description: 'Read', surfaces: ['mcp'], inputSchema: { type: 'object', properties: {} },
    };
    const pluginToolCatalog = [declaration];
    expect(getActionToolIdForToolName(declaration.name, { pluginToolCatalog })).toBe(declaration.actionId);
    const before = createHappierToolInventory({ surface: 'mcp', pluginToolCatalog, actionsSettings: null });
    const replacement: ProjectedPluginToolCatalogEntry = { ...declaration, name: 'acme_read_next', inputSchema: {
      type: 'object', properties: { label: { type: 'string' } }, required: ['label'],
    } };
    pluginToolCatalog.splice(0, 1, replacement);
    expect.soft(getActionToolIdForToolName(declaration.name, { pluginToolCatalog })).toBeNull();
    expect.soft(getActionToolIdForToolName(replacement.name, { pluginToolCatalog })).toBe(declaration.actionId);
    const after = createHappierToolInventory({ surface: 'mcp', pluginToolCatalog, actionsSettings: null });
    expect(after.actionToolNameToId.has('acme_read')).toBe(false);
    expect(after.tools.find(tool => tool.name === replacement.name)?.inputSchema).toBe(replacement.inputSchema);
    expect(after.actionToolNameToId.get(replacement.name)).toBe(declaration.actionId);
    expect(before.actionToolNameToId.has('acme_read_next')).toBe(false);
    pluginToolCatalog.length = 0;
    expect(createHappierToolInventory({ surface: 'mcp', pluginToolCatalog, actionsSettings: null })
      .tools.some(tool => tool.toolId === declaration.toolId)).toBe(false);
  });
  it('derives the dispatch map from the same current exposure decisions as the advertised tools', () => {
    const admitted: ActionId[] = [];
    const inventory = createHappierToolInventory({
      surface: 'cli', pluginToolCatalog: [], actionsSettings: null,
      isActionEnabled: id => { admitted.push(id); return true; },
      isServerFeatureEnabled: () => false,
    });
    const toolActions = new Map(inventory.tools.flatMap(tool => tool.actionId ? [[tool.name, tool.actionId] as const] : []));
    expect(inventory.actionToolNameToId).toEqual(toolActions);
    // One exposure admission per Action-backed tool. Building its dispatch
    // mapping must not re-admit the same advertised declarations.
    expect(admitted.filter(id => id === 'action.spec.get')).toHaveLength(1);
  });

  it.each(['agent', 'mcp', 'cli'] as const)('keeps each plugin tool binding on its own %s surface', surface => {
    const pluginToolCatalog: ProjectedPluginToolCatalogEntry[] = (['agent', 'mcp', 'cli'] as const).map(bindingSurface => ({
      toolId: `acme.inventory/${bindingSurface}`,
      actionId: `acme.inventory/actions/${bindingSurface}`,
      toolExposure: { agent: 'direct', mcp: 'direct', cli: 'direct' },
      name: `acme_read_${bindingSurface}`,
      title: 'Read inventory', description: 'Read through a surface-specific tool binding',
      inputSchema: { type: 'object', properties: {} },
      surfaces: [bindingSurface],
    }));
    const inventory = createHappierToolInventory({ surface, pluginToolCatalog, actionsSettings: null });
    expect(inventory.tools.filter(tool => tool.toolId?.startsWith('acme.inventory/')).map(tool => tool.name))
      .toEqual([`acme_read_${surface}`]);
    expect([...inventory.actionToolNameToId].filter(([name]) => name.startsWith('acme_read_')))
      .toEqual([[`acme_read_${surface}`, `acme.inventory/actions/${surface}`]]);
  });

  it.each([64, 512])('projects %i admitted plugin declarations without whole-catalog reprojection per tool', (size) => {
    let schemaReads = 0;
    let identityReads = 0;
    const inputSchema: ProjectedPluginToolCatalogEntry['inputSchema'] = { type: 'object', properties: { sessionId: { type: 'string' } },
      required: ['sessionId'], additionalProperties: false };
    const pluginToolCatalog: ProjectedPluginToolCatalogEntry[] = Array.from({ length: size }, (_, index) => ({
      toolId: `acme.inventory/action-${index}`,
      toolExposure: { agent: 'direct' },
      get actionId() { identityReads += 1; return `acme.inventory/actions/action-${index}`; },
      name: `acme_inventory_${index}`,
      title: `Inventory ${index}`,
      description: 'An admitted external tool',
      get inputSchema() { schemaReads += 1; return inputSchema; },
      ...(index % 2 === 0 ? { contextualDefaults: { sessionId: 'current_session' as const } } : {}),
      surfaces: ['agent'],
      safety: 'safe',
    }));
    const startedAt = performance.now();
    const inventory = createHappierToolInventory({ surface: 'agent', pluginToolCatalog, actionsSettings: null });
    const elapsedMs = performance.now() - startedAt;
    const projected = inventory.tools.filter(tool => tool.toolId?.startsWith('acme.inventory/'));
    expect(projected).toHaveLength(size);
    for (const tool of projected) {
      expect(tool.inputSchema).toBe(inputSchema);
      expect(inventory.actionToolNameToId.get(tool.name)).toBe(tool.actionId);
    }
    console.info(JSON.stringify({ contract: 'native-tool-inventory', size, schemaReads, identityReads, elapsedMs }));
    // Admit each declaration once. Per-tool lookup and dispatch-map derivation
    // must not scan or re-project the source inventory.
    expect(schemaReads).toBe(size);
    expect(identityReads).toBe(size);

    const prepared = prepareHappierMcpToolInventory({ inventory, sessionId: 'inventory-session' });
    expect(prepared.tools.filter(tool => tool.toolId?.startsWith('acme.inventory/'))).toHaveLength(size);
    const withDefault = prepared.registrations.find(entry => entry.tool.name === 'acme_inventory_0')!;
    const withoutDefault = prepared.registrations.find(entry => entry.tool.name === 'acme_inventory_1')!;
    expect(z.toJSONSchema(withDefault.meta.inputSchema, { io: 'input' }).required ?? []).not.toContain('sessionId');
    expect(z.toJSONSchema(withoutDefault.meta.inputSchema, { io: 'input' }).required).toContain('sessionId');
    // Schema preparation consumes the admitted declarations too; contextual
    // defaults must not rescan that same source once per registered tool.
    expect(schemaReads).toBe(size);
    expect(identityReads).toBe(size);

    const settings = ActionsSettingsV1Schema.parse({ v: 1, actions: {
      'acme.inventory/actions/action-0': { enabled: false },
    } });
    const changed = createHappierToolInventory({ surface: 'agent', pluginToolCatalog, actionsSettings: settings });
    expect(changed.tools.some(tool => tool.name === 'acme_inventory_0')).toBe(false);
    expect(changed.actionToolNameToId.has('acme_inventory_0')).toBe(false);
    expect(changed.actionToolNameToId.get('acme_inventory_1')).toBe('acme.inventory/actions/action-1');
  });
});
