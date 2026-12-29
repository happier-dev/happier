import { definePlugin, defineUiSurfaceDefinition } from '@happier-dev/plugin-sdk';
import { defineAccountCollection } from '@happier-dev/plugin-sdk/collections';
import { defineProtocolNumber, defineProtocolObject, defineProtocolString } from '@happier-dev/plugin-sdk/protocol';
import { requireAccountStorage } from '@happier-dev/plugin-sdk/storage';

const origin1 = 'http://127.0.0.1:49683';
const origin2 = 'http://127.0.0.1:49684';
const closed = { policy: 'closed' } as const;
const empty = defineProtocolObject({}, closed);
const result = defineProtocolObject({ outcome: defineProtocolString() }, closed);
const surfaces = ['cli', 'ui'] as const;
const rows = defineAccountCollection({
  id: 'samples',
  schemaVersion: 1,
  schema: defineProtocolObject({ id: defineProtocolString({ maxLength: 80 }), title: defineProtocolString({ maxLength: 80 }) }, closed),
  rowIdField: 'id',
  identityFields: [],
  serverReadable: ['id', 'title'],
  indexes: [{ id: 'by-id', fields: [{ field: 'id', direction: 'asc' }] }],
  uiQueries: [{ id: 'list', indexId: 'by-id', parameters: {}, prefix: [], order: 'asc', pageSize: 10, projectedFields: ['id', 'title'] }],
  relations: [],
});

const checkPage = defineUiSurfaceDefinition({
  id: 'check-page',
  placement: 'appPage',
  title: 'LB8 Action Check',
  renderer: { kind: 'declarative', root: { kind: 'action', action: 'check', label: 'Run harmless check' } },
});

const rowsPage = defineUiSurfaceDefinition({
  id: 'rows',
  placement: 'appPage',
  title: 'LB8 Row and Form',
  renderer: {
    kind: 'declarative',
    root: {
      kind: 'stack',
      children: [
        { kind: 'field', label: 'Sample title', control: { kind: 'text', settingId: 'sample-title' } },
        { kind: 'action', action: 'save-sample', label: 'Save sample row' },
        {
          kind: 'collectionList',
          label: 'Samples',
          source: { collectionId: 'samples', uiQueryId: 'list' },
          projection: { titleField: { field: 'title', kind: 'string' } },
          secondaryCommands: [{ kind: 'action', action: 'inspect-sample' }],
        },
      ],
    },
  },
});

const secretPage = defineUiSurfaceDefinition({
  id: 'credential-page',
  placement: 'appPage',
  title: 'LB8 Credential Check',
  renderer: {
    kind: 'declarative',
    root: {
      kind: 'stack',
      children: [
        { kind: 'field', label: 'Test credential', control: { kind: 'secret', settingId: 'room-key' } },
        { kind: 'action', action: 'probe', label: 'Check private endpoints' },
      ],
    },
  },
});

export const { manifest, activate, collectionMigrations } = definePlugin({
  id: 'qa.lb8-part4',
  version: '0.1.0',
  displayName: 'LB8 Part 4',
  description: 'Private QA fixture for portable Account page Actions.',
  runtime: { apiVersion: 1 },
  entrypoints: { daemon: './dist/index.js', development: './src/index.ts' },
  hostAccess: {
    required: [{
      id: 'local-probes',
      capability: 'network',
      reason: 'Contact the two private loopback test endpoints.',
      scope: { methods: ['GET'], targets: [{ kind: 'fixedOrigin', origin: origin1 }, { kind: 'fixedOrigin', origin: origin2 }] },
    }],
  },
  settings: {
    preferences: {
      title: 'LB8 fixture settings',
      scope: 'account',
      target: { kind: 'plugin' },
      fields: [
        { id: 'sample-title', title: 'Sample title', schema: { type: 'string' } },
        { id: 'room-key', title: 'Test credential', secret: true, schema: { type: 'string' } },
      ],
    },
  },
  accountCollections: { samples: rows },
  ui: { surfaces: [checkPage, rowsPage, secretPage] },
  actions: {
    check: {
      title: 'Run harmless check', surfaces, inputSchema: empty, resultSchema: result,
      run() { return { outcome: 'LB8 check answered' }; },
    },
    'save-sample': {
      title: 'Save sample row', surfaces, inputSchema: empty, resultSchema: result,
      async run(_input, context) {
        const requestedTitle = await context.services.settings.forScope({ kind: 'account' }).get('sample-title', { signal: context.signal });
        const title = typeof requestedTitle === 'string' && requestedTitle.trim() ? requestedTitle.slice(0, 80) : 'Library sample';
        const collection = requireAccountStorage(context, { code: 'sample_storage_unavailable', message: 'Sample storage is unavailable.' }).collection(rows);
        const previous = await collection.get('sample', { signal: context.signal });
        await collection.put({ id: 'sample', title }, { expectedRevision: previous?.revision ?? 'absent', signal: context.signal });
        return { outcome: 'Sample saved' };
      },
    },
    'inspect-sample': {
      title: 'Inspect sample row', surfaces, placementBindings: ['rowAction'],
      inputSchema: defineProtocolObject({
        collection: defineProtocolObject({ pluginId: defineProtocolString(), collectionId: defineProtocolString() }, closed),
        rowId: defineProtocolString(),
        revision: defineProtocolNumber({ integer: true, minimum: 0 }),
      }, closed),
      resultSchema: result,
      run({ rowId }) { return { outcome: rowId === 'sample' ? 'Sample row answered' : 'Unexpected row' }; },
    },
    probe: {
      title: 'Check private endpoints', surfaces, inputSchema: empty, resultSchema: result,
      async run(_input, context) {
        const signal = context.signal;
        const secret = await context.services.secrets.get('room-key', { reason: 'Send the invented credential to the loopback test endpoint.', signal });
        const response = await context.services.http.request({
          url: origin1 + '/redirect',
          method: 'GET',
          headers: { authorization: 'Bearer ' + secret },
          redirect: 'follow',
        }, { signal });
        const message = new TextDecoder().decode(response.body);
        return { outcome: message === 'header arrived: no' ? 'Endpoint 2: no' : message === 'header arrived: yes' ? 'Endpoint 2: yes' : 'Unexpected endpoint result' };
      },
    },
  },
});
