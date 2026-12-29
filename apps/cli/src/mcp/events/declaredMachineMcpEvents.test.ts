import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { createPluginTestkit } from '@happier-dev/plugin-sdk/testing';
import { MAX_AUTOMATION_SOURCE_DISPLAY_LABEL_CODE_POINTS } from '@happier-dev/protocol/automations/automationEventV1';
import { compilePluginJsonSchema } from '@happier-dev/protocol/plugins/actions/json-schema-validation';
import { normalizePluginActionInputHintsV2 } from '@happier-dev/protocol/plugins/actions/v2';
import { resolveEffectiveInputFields } from '@happier-dev/protocol/inputs/inputFieldRuntime';
import { expect, it } from 'vitest';

import { compileActionCliFieldsFromJsonSchema } from '@/cli/actions/fieldCompiler';
import { parseActionCliInput } from '@/cli/actions/parseCommandInput';

import { declareMachineMcpEvents } from './declaredMachineMcpEvents';
import { projectMcpEventsToAutomationCatalog } from './projectMcpEventsToAutomationCatalog';

it('asks a person only for the arguments an MCP event declares', () => {
  const declared = declareMachineMcpEvents({
    sources: [{ id: 'shop', title: 'Shop', descriptors: [
      { name: 'order.created', delivery: ['push'] },
      { name: 'order.shipped', delivery: ['push'], inputSchema: {
        type: 'object', properties: { product: { type: 'string' } },
      } },
      { name: 'stock.low', delivery: ['push'], inputSchema: {
        type: 'object', properties: { product: { type: 'string' } }, required: ['product'],
      } },
      { name: 'stock.high', delivery: ['push'], inputSchema: {
        type: 'object', properties: { product: { type: 'string' } },
        allOf: [{ required: ['product'] }],
      } },
    ] }],
    cliRoot: process.cwd(), version: '1.0.0',
    readHistoryGapTransport: () => null,
    acknowledgeHistoryGap: async () => ({ kind: 'stale' }),
  });
  const setups = Object.fromEntries((declared?.module.manifest.contributes.actions ?? [])
    .filter(action => action.id.endsWith('/setup'))
    .map(action => [action.title, action.inputSchema]));

  expect(setups).toMatchObject({
    'Configure MCP event (order.created)': { properties: {} },
    'Configure MCP event (stock.low)': { properties: { input: { properties: { product: { type: 'string' } } } } },
  });
  expect(setups['Configure MCP event (order.created)']).not.toHaveProperty('properties.input');
  const validate = (event: string, value: unknown) =>
    compilePluginJsonSchema(setups[`Configure MCP event (${event})`] ?? {})(value);
  expect(validate('order.created', {})).toBe(true);
  expect(validate('order.shipped', {})).toBe(true);
  expect(validate('stock.low', { input: { product: 'one' } })).toBe(true);
  expect(validate('stock.low', {})).toBe(false);
  expect(validate('stock.high', { input: { product: 'one' } })).toBe(true);
  expect(validate('stock.high', {})).toBe(false);
});

it('offers delivery to direct Action callers while the event editor asks for source details', () => {
  const declared = declareMachineMcpEvents({
    sources: [{ id: 'shop', title: 'Shop', descriptors: [{
      name: 'stock.low', delivery: ['poll', 'webhook'], inputSchema: {
        type: 'object', properties: { product: { type: 'string' } }, required: ['product'],
      },
    }] }],
    cliRoot: process.cwd(), version: '1.0.0',
    readHistoryGapTransport: () => null,
    acknowledgeHistoryGap: async () => ({ kind: 'stale' }),
  });
  const setup = declared?.module.manifest.contributes.actions.find(action => action.id.endsWith('/setup'));
  if (!setup?.inputSchema) throw new Error('Missing MCP event setup Action');
  const inputHints = normalizePluginActionInputHintsV2(setup.inputHints, setup.inputSchema);
  const fields = compileActionCliFieldsFromJsonSchema({ jsonSchema: setup.inputSchema, hints: inputHints });
  for (const delivery of ['poll', 'webhook']) {
    expect(parseActionCliInput({ fields, positionals: [] }, ['--delivery', delivery]))
      .toMatchObject({ ok: true, callerOverlay: { delivery } });
  }
  expect(resolveEffectiveInputFields({ inputHints }, {}, { contextSlots: [] }).map(field => field.path))
    .toEqual(['input']);
});

it('retains the rest of the catalog when a provider argument schema cannot compile', () => {
  const events = projectMcpEventsToAutomationCatalog({ serverId: 'shop', events: [
    { name: 'broken', inputSchema: {
      type: 'object', properties: { product: { type: 'string', pattern: '[' } },
    } },
    { name: 'available' },
  ] });
  expect(events.map(event => event.setupAction.inputSchema?.properties?.eventName?.const)).toEqual([
    'broken',
    'available',
  ]);
});

it.each([
  { title: 'Cafe\u0301', expected: 'MCP event · Shop: Café' },
  { title: '🧪'.repeat(MAX_AUTOMATION_SOURCE_DISPLAY_LABEL_CODE_POINTS) },
])('sets up an event with a provider title outside the saved label format', async ({ title, expected }) => {
  const declared = declareMachineMcpEvents({
    sources: [{ id: 'shop', title: 'Shop', descriptors: [{ name: 'order.created', title, delivery: ['push'] }] }],
    cliRoot: process.cwd(), version: '1.0.0',
    readHistoryGapTransport: () => null,
    acknowledgeHistoryGap: async () => ({ kind: 'stale' }),
  });
  if (!declared) throw new Error('Missing MCP event declaration');
  const manifest = parsePluginManifest(declared.module.manifest);
  if (!manifest.ok) throw new Error('Expected a valid MCP event manifest');
  const action = declared.module.manifest.contributes.actions.find(candidate => candidate.id.endsWith('/setup'));
  if (!action) throw new Error('Missing MCP event setup Action');
  const kit = await createPluginTestkit({ manifest: manifest.manifest, module: declared.module });
  try {
    const result = await kit.invokeAction(action.id, {});
    expect(result).toMatchObject({ sourceConfig: { serverId: 'shop', eventName: 'order.created' } });
    const label = (result as { displayLabel: string }).displayLabel;
    if (expected !== undefined) expect(label).toBe(expected);
    else expect(Array.from(label)).toHaveLength(MAX_AUTOMATION_SOURCE_DISPLAY_LABEL_CODE_POINTS);
  } finally {
    await kit.dispose();
  }
});

it.each<{
  name: string;
  constraints: Record<string, unknown> & { properties?: Record<string, unknown> };
  valid?: Record<string, unknown>;
}>([
  { name: 'unsupported format', constraints: { properties: { region: { type: 'integer', format: 'int64' } } }, valid: { warehouse: 'west', region: 42 } },
  { name: 'unsupported type form', constraints: { type: ['object', 'null'] } },
  { name: 'boolean property schema', constraints: { properties: { x: true }, additionalProperties: false }, valid: { warehouse: 'west', x: 'aisle' } },
  { name: 'nested negation', constraints: { not: { minProperties: 3 } } },
  { name: 'lossy exclusive alternatives', constraints: { oneOf: [{ minProperties: 1 }, { maxProperties: 0 }] } },
  { name: 'conditional and dependency', constraints: { if: { required: ['warehouse'] }, then: { required: ['region'] }, dependencies: { warehouse: ['region'] } } },
  { name: 'pattern property and closed remainder', constraints: { patternProperties: { '^extension': true }, additionalProperties: false }, valid: { warehouse: 'west', extensionName: 'aisle' } },
  { name: 'property names', constraints: { propertyNames: { not: { minContains: 1, const: 'warehouse' } } } },
  { name: 'pruned reference target', constraints: { properties: { region: { $ref: '#/dependentSchemas/region' } }, dependentSchemas: { region: { type: 'string' } } }, valid: { warehouse: 'west', region: 'north' } },
  { name: 'indirect negation', constraints: { properties: { warehouse: { not: { $ref: '#/definitions/blocked' } } }, definitions: { blocked: { const: 'west', minContains: 1 } } } },
])('preserves usable MCP events with $name in a peer schema', ({ constraints, valid = { warehouse: 'west' } }) => {
  const schema = {
    type: 'object', required: ['warehouse'], ...constraints,
    properties: { warehouse: { type: 'string' }, ...constraints.properties },
  };
  const [entry] = projectMcpEventsToAutomationCatalog({ serverId: 'shop', events: [{
    name: 'stock.changed', inputSchema: schema, payloadSchema: schema,
  }] });
  const payloadDataSchema = entry?.event.payloadSchema?.properties?.data;
  if (!entry?.setupAction.inputSchema || !payloadDataSchema) {
    throw new Error('The peer schema hid the event');
  }
  const validateSource = compilePluginJsonSchema(entry.setupAction.inputSchema);
  const validatePayload = compilePluginJsonSchema(payloadDataSchema);
  const address = { serverId: 'shop', eventName: 'stock.changed' };
  expect.soft(validateSource({ ...address, input: valid })).toBe(true);
  expect.soft(validateSource({ ...address, input: {} })).toBe(false);
  expect.soft(validatePayload(valid)).toBe(true);
  expect.soft(validatePayload({})).toBe(false);
});

it('keeps intact references and exclusive branches in an MCP event schema', () => {
  const [entry] = projectMcpEventsToAutomationCatalog({ serverId: 'shop', events: [{
    name: 'stock.changed', inputSchema: {
      type: 'object', required: ['warehouse'], properties: { warehouse: { $ref: '#/$defs/warehouse' } },
      $defs: { warehouse: { oneOf: [{ type: 'string' }, { const: 'reserved' }] } },
    },
  }] });
  if (!entry?.setupAction.inputSchema) throw new Error('Missing MCP event setup');
  const validate = compilePluginJsonSchema(entry.setupAction.inputSchema);
  const address = { serverId: 'shop', eventName: 'stock.changed' };
  expect(validate({ ...address, input: { warehouse: 'west' } })).toBe(true);
  expect(validate({ ...address, input: { warehouse: 'reserved' } })).toBe(false);
});
