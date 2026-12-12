import { readFile } from 'node:fs/promises';
import { databaseActionLocalIdV1, TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1 } from '@happier-dev/database-protocol';
import { telemetryCollectorActionSourceV1 } from '@happier-dev/protocol/actions/actionIdsDatabaseV1';
import { parsePluginManifest } from '@happier-dev/plugin-sdk/manifest';
import { assertTriageSourceContributionV1 } from '@happier-dev/triage-protocol/testing/v1';
import { describe, expect, it } from 'vitest';

import { PLUGIN_MANIFEST } from './manifest.js';

describe('Telemetry plugin manifest', () => {
  it('publishes the retention read on the collector for all analytics Action surfaces', () => {
    const id = TELEMETRY_EVENTS_RETENTION_ACTION_ID_V1;
    expect(telemetryCollectorActionSourceV1(id)).toBe('environment');
    const action = PLUGIN_MANIFEST.contributes.actions.find(action => action.id === databaseActionLocalIdV1(id));
    expect(action).toMatchObject({
      readOnly: true, execution: { target: 'daemon' },
      surfaces: expect.arrayContaining(['ui', 'cli', 'agent', 'mcp']),
    });
  });

  it.each(['events/web-vitals', 'events/referral-channels'] as const)(
    'publishes %s on the collector for all analytics Action surfaces',
    (localId) => {
      expect(telemetryCollectorActionSourceV1(`happier.telemetry/actions/${localId}`)).toBe('environment');
      const action = PLUGIN_MANIFEST.contributes.actions.find(action => action.id === localId);
      expect(action).toMatchObject({
        readOnly: true, execution: { target: 'daemon' },
        surfaces: expect.arrayContaining(['ui', 'cli', 'agent', 'mcp']),
      });
    },
  );

  it('contributes Insights to the App Rail with its own column and bundled renderers', async () => {
    const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui/declarationProjection');
    const entries = projectPluginPortableUiDeclarationsV1(PluginManifestV2Schema.parse(PLUGIN_MANIFEST));
    const page = entries['surfacePlacement:happier.telemetry:insights'];
    expect(page).toMatchObject({
      binding: { kind: 'destination', container: 'appPage', targetKind: 'app' },
      display: { placement: { kind: 'rail' } },
      column: { renderer: { contributionId: 'insights-column' } },
    });
    const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')) as {
      exports: Readonly<Record<string, string>>;
    };
    for (const id of ['insights-page', 'insights-column']) {
      const renderer = PLUGIN_MANIFEST.contributes.ui.renderers.find(candidate => candidate.id === id);
      expect(renderer?.kind).toBe('reactNative');
      if (renderer?.kind === 'reactNative') expect(packageJson.exports[`./happier-plugin-ui/${renderer.artifact}`]).toBeDefined();
    }
  });

  it('offers a cold default-off Requests field on Services through the existing Resource', async () => {
    const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui/declarationProjection');
    const { TELEMETRY_REQUESTS_FIELD_ID_V1, TELEMETRY_REQUESTS_LIST_EXTENSION_ID_V1, DATABASE_CAPTURE_RESOURCE_ID_V1 } = await import('@happier-dev/database-protocol');
    const manifest = PluginManifestV2Schema.parse(PLUGIN_MANIFEST);
    const extension = manifest.contributes.ui.listExtensions?.find(item => item.id === TELEMETRY_REQUESTS_LIST_EXTENSION_ID_V1);
    expect(extension).toMatchObject({ entity: 'service' });
    expect(extension?.filterFields).toEqual(expect.arrayContaining([{ id: TELEMETRY_REQUESTS_FIELD_ID_V1, title: 'Requests',
        source: { resource: DATABASE_CAPTURE_RESOURCE_ID_V1 },
        value: { kind: 'number', unit: '{request}' },
        column: { title: 'Requests', qualifier: '24 h', width: 112, align: 'end', priority: 20, defaultHidden: true } }],
    ));
    expect(extension?.filterFields?.filter(field => field.byline)).toMatchObject([
      { id: 'http-p95', source: { resource: DATABASE_CAPTURE_RESOURCE_ID_V1, fact: 'http-p95' }, value: { kind: 'number', unit: 'ms' } },
      { id: 'http-error-rate', source: { resource: DATABASE_CAPTURE_RESOURCE_ID_V1, fact: 'http-error-rate' }, value: { kind: 'number', unit: '1' } },
      { id: 'open-issues', source: { resource: 'environment-open-issues', fact: 'open-issues' }, value: { kind: 'number', unit: '{issue}' } },
    ]);
    const serviceColumns = projectPluginPortableUiDeclarationsV1(manifest)[`listExtension:happier.telemetry:${TELEMETRY_REQUESTS_LIST_EXTENSION_ID_V1}`];
    const optionalColumn = { width: expect.any(Number), align: 'end', priority: expect.any(Number), defaultHidden: true };
    expect(serviceColumns).toMatchObject({ listExtension: {
      entity: 'service',
      filterFields: expect.arrayContaining(['http-p95', 'http-error-rate', 'open-issues'].map(id =>
        expect.objectContaining({ id, source: expect.objectContaining({ fact: id }), byline: true,
          column: expect.objectContaining(optionalColumn) }))),
    } });
    const requestsColumn = extension?.filterFields?.find(field => field.id === TELEMETRY_REQUESTS_FIELD_ID_V1)?.column;
    const errorsColumn = extension?.filterFields?.find(field => field.id === 'http-error-rate')?.column;
    expect(errorsColumn?.priority).toBeGreaterThan(requestsColumn?.priority ?? Number.POSITIVE_INFINITY);
  });

  it('passes the host manifest parser', () => {
    const parsed = parsePluginManifest(PLUGIN_MANIFEST);
    expect(
      parsed.ok
        ? []
        : parsed.diagnostics.map((diagnostic) => diagnostic.message),
    ).toEqual([]);
  });

  it('registers the Happier exceptions source with a detail renderer whose artifact the package exports', async () => {
    expect(() =>
      assertTriageSourceContributionV1(PLUGIN_MANIFEST),
    ).not.toThrow();
    const [contribution] =
      PLUGIN_MANIFEST.contributes.targetedPluginContributions;
    const detail = contribution?.surfaces?.detail;
    expect(detail?.renderer).toBeDefined();
    const renderer = PLUGIN_MANIFEST.contributes.ui.renderers.find(
      (candidate) => candidate.id === detail?.renderer,
    );
    expect(renderer?.kind).toBe('reactNative');
    const artifact =
      renderer?.kind === 'reactNative' ? renderer.artifact : undefined;
    const packageJson = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ) as Readonly<{ exports: Readonly<Record<string, unknown>> }>;
    expect(packageJson.exports[`./happier-plugin-ui/${String(artifact)}`]).toBe(
      './src/ui/exceptionDetail.tsx',
    );
  });
});

describe('Telemetry widgets (D36)', () => {
  it('offers App vitals, Metric and Slowest routes as installed App widgets the person adds, never auto-added', async () => {
    const { projectPluginPortableUiDeclarationsV1 } = await import('@happier-dev/protocol/plugins/contributions/ui/declarationProjection');
    const { PluginManifestV2Schema } = await import('@happier-dev/protocol/plugins/manifest/v2');
    const { DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1, DEPLOYMENT_TELEMETRY_ROUTES_OPTIONS_SOURCE_ID_V1 } = await import('@happier-dev/protocol/inputs/deploymentTelemetryEnvironmentOptions');
    // The host's own normalizer, as the daemon runs it at load.
    const manifest = PluginManifestV2Schema.parse(PLUGIN_MANIFEST);
    const entries = projectPluginPortableUiDeclarationsV1(manifest);
    const packageJson = JSON.parse(
      await readFile(new URL('../package.json', import.meta.url), 'utf8'),
    ) as Readonly<{ exports: Readonly<Record<string, unknown>> }>;
    for (const id of ['app-vitals', 'metric', 'slowest-routes']) {
      const placement = entries[`surfacePlacement:happier.telemetry:${id}`];
      expect(placement, id).toMatchObject({ target: { kind: 'app' } });
      const view = manifest.contributes.ui.views.find(candidate => candidate.id === id);
      expect(view).toMatchObject({ container: 'widget', home: { default: 'available' } });
      const environment = view && 'inputs' in view ? view.inputs?.fields.find(field => field.path === 'environment') : undefined;
      // The Environment picker is the host's option source, named by its owner's constant.
      expect(environment?.optionsSourceId).toBe(DEPLOYMENT_TELEMETRY_ENVIRONMENTS_OPTIONS_SOURCE_ID_V1);
      // Add widget says what each one is for, under its title.
      expect(placement).toHaveProperty('display.description.fallback', expect.any(String));
      const renderer = manifest.contributes.ui.renderers.find(candidate => candidate.id === view?.renderer);
      const artifact = renderer?.kind === 'reactNative' ? renderer.artifact : undefined;
      expect(packageJson.exports[`./happier-plugin-ui/${String(artifact)}`], id).toMatch(/^\.\/src\/ui\/widgets\/.+Widget\.tsx$/);
    }
    const metric = manifest.contributes.ui.views.find(candidate => candidate.id === 'metric');
    const route = metric && 'inputs' in metric ? metric.inputs?.fields.find(field => field.path === 'route') : undefined;
    // Metric's Route picker lists what the chosen Environment served, from the host's option source.
    expect(route).toMatchObject({ widget: 'select', required: false, optionsSourceId: DEPLOYMENT_TELEMETRY_ROUTES_OPTIONS_SOURCE_ID_V1 });
  });
});
