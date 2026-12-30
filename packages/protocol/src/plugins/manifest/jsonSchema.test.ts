import { artifactHtmlBundleFromBodyV1 } from '../../artifacts/artifactHtmlV1.js';
import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Ajv2020 from 'ajv/dist/2020.js';

import { generatePluginManifestSchema } from '../../../../../apps/website/scripts/generate-plugin-manifest-schema.mjs';

import { PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1 } from '../contributions/ui/surfaceRegistry.js';
import { createPluginManifestJsonSchemaV2 } from './jsonSchema.js';
import { PluginManifestV2Schema } from './v2.js';

const validManifest = {
  schemaVersion: 2,
  id: 'acme.schema',
  version: '0.1.0',
  displayName: 'Schema fixture',
  engines: { happier: '^0.3.0' },
  runtime: { apiVersion: 1 },
  entrypoints: {
    daemon: './dist/index.js',
    development: './src/index.ts',
  },
  contributes: {
    actions: [{
      id: 'hello',
      title: 'Hello',
      scopes: ['global'],
      surfaces: ['cli'],
      placementBindings: ['commandPalette'],
      dangerLevel: 'safe',
      execution: { target: 'daemon' },
    }],
  },
} as const;

const externalManifestAjv = new Ajv2020({
  strict: true,
  strictTuples: false,
  validateFormats: false,
});
for (const keyword of [
  'x-happier-max-utf8-bytes',
  'x-happier-max-serialized-utf8-bytes',
]) {
  externalManifestAjv.addKeyword({ keyword, valid: true });
}
const validateExternalManifest = externalManifestAjv.compile(createPluginManifestJsonSchemaV2());

function manifestForDestinationBindingSlot(slot: typeof PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1[number]) {
  const renderer = {
    id: 'slot-renderer',
    kind: 'declarative',
    root: { kind: 'text', text: 'Slot' },
  } as const;
  if (slot.container === 'settingsPage') {
    return {
      ...validManifest,
      contributes: {
        ui: {
          renderers: [renderer],
          settingsPages: [{
            id: 'settings-slot',
            group: { kind: 'host', id: 'general' },
            title: 'Settings slot',
            renderer: renderer.id,
          }],
        },
      },
    };
  }
  return {
    ...validManifest,
    contributes: {
      ui: {
        renderers: [renderer],
        views: [{
          id: 'slot-view',
          container: slot.container,
          target: slot.targetKind === 'browser'
            ? { kind: slot.targetKind, browserViewIdPath: 'browserViewId' }
            : { kind: slot.targetKind },
          renderer: renderer.id,
        }],
      },
    },
  };
}

describe('createPluginManifestJsonSchemaV2', () => {
  it.each(['tools', 'commands'])('rejects the retired %s family even when empty at both authoring boundaries', (family) => {
    const manifest = { ...validManifest, contributes: { [family]: [] } };
    expect(PluginManifestV2Schema.safeParse(manifest).success).toBe(false);
    expect(validateExternalManifest(manifest)).toBe(false);
  });

  it('keeps catalog hook inputs closed at both canonical and external authoring boundaries', () => {
    const hook = { id: 'spawned', on: 'session.spawned' };
    const { runtime: _runtime, engines: _engines, ...authorManifest } = validManifest;
    const withHook = (value: unknown) => ({ ...authorManifest, contributes: { hooks: [value] } });
    expect(PluginManifestV2Schema.safeParse(withHook(hook)).success).toBe(true);
    expect(validateExternalManifest(withHook(hook))).toBe(true);
    for (const invalid of [
      { ...hook, on: 'acme.unknown' },
      { ...hook, hookApiVersion: 1 },
      { ...hook, metadata: { arbitrary: true } },
      { ...hook, priority: 'high' },
    ]) {
      expect(PluginManifestV2Schema.safeParse(withHook(invalid)).success).toBe(false);
      expect(validateExternalManifest(withHook(invalid))).toBe(false);
    }
  });

  it('publishes the supplied current source producer through the canonical website writer', async () => {
    const publicDir = await mkdtemp(join(tmpdir(), 'happier-plugin-manifest-source-schema-'));
    try {
      const outputPath = await generatePluginManifestSchema({
        publicDir, createSchema: createPluginManifestJsonSchemaV2,
      });
      const bytes = await readFile(outputPath, 'utf8');
      const schema = createPluginManifestJsonSchemaV2();
      expect(outputPath).toBe(join(publicDir, 'schemas', 'plugin-manifest-v2.json'));
      expect(JSON.parse(bytes)).toEqual(schema);
      expect(bytes).toBe(`${JSON.stringify(schema)}\n`);
    } finally {
      await rm(publicDir, { recursive: true, force: true });
    }
  });

  it('deterministically derives the external schema from the canonical host schema', () => {
    const first = createPluginManifestJsonSchemaV2();
    const second = createPluginManifestJsonSchemaV2();

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(first).toMatchObject({
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      $id: 'https://happier.dev/schemas/plugin-manifest-v2.json',
      title: 'Happier Plugin Manifest v2',
      type: 'object',
      additionalProperties: false,
    });

    expect(PluginManifestV2Schema.safeParse(validManifest).success).toBe(true);
    expect(validateExternalManifest(validManifest)).toBe(true);

    const manifestWithSessionExtrasValues = (values: unknown) => ({
      ...validManifest,
      contributes: {
        agents: [{
          id: 'fixture-agent',
          title: 'Fixture Agent',
          runtime: { kind: 'custom' },
          primary: 'sessions',
          capabilities: { sessions: { open: ['create'], delivery: ['newTurn'], cancel: true } },
          ui: {
            behavior: {
              descriptorId: 'acme.uiBehavior.v1',
              payload: { sessionExtras: { outputKey: 'acmeMode', values } },
            },
          },
        }],
      },
    });
    const valid = manifestWithSessionExtrasValues(['fast', 'thorough']);
    expect(PluginManifestV2Schema.safeParse(valid).success).toBe(true);
    expect(validateExternalManifest(valid)).toBe(true);
    for (const values of [[], 'fast', ['']]) {
      const invalid = manifestWithSessionExtrasValues(values);
      expect(PluginManifestV2Schema.safeParse(invalid).success).toBe(false);
      expect(validateExternalManifest(invalid)).toBe(false);
    }
  });

  it('rejects a host-rejected unknown behavior key at the generated schema boundary', () => {
    const invalid = { ...validManifest, uses: ['actions'] };

    expect(PluginManifestV2Schema.safeParse(invalid).success).toBe(false);
    expect(validateExternalManifest(invalid)).toBe(false);
  });

  it('keeps hosted HTML and the widget role aligned at both manifest boundaries', () => {
    const renderer = {
      id: 'inline-status',
      kind: 'hostedHtml',
      source: artifactHtmlBundleFromBodyV1('<main>Status</main>'),
      requiredHostMethods: ['context'],
      requestedCapabilities: { networkOrigins: ['https://status.example.com'] },
    } as const;
    const valid = {
      ...validManifest,
      contributes: {
        ui: {
          renderers: [renderer],
          views: [{ sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' },
            id: 'session-status',
            container: 'widget',
            target: { kind: 'session' },
            inputs: { fields: [{ path: 'session', title: 'Session', widget: 'json', required: true }] },
            inputSchema: { type: 'object', properties: { session: { type: 'object' } }, required: ['session'], additionalProperties: false },
            sessionInputPath: 'session',
            renderer: renderer.id,
            title: 'Session status',
          }],
        },
      },
    } as const;

    expect(PluginManifestV2Schema.safeParse(valid).success).toBe(true);
    expect(validateExternalManifest(valid)).toBe(true);

    const homeWidget = {
      ...valid,
      contributes: { ui: { ...valid.contributes.ui, views: [{ sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' },
        id: 'home-status',
        container: 'widget',
        target: { kind: 'app' },
        renderer: renderer.id,
        title: 'Home status',
        home: { default: 'shown' },
      }] } },
    } as const;
    expect(PluginManifestV2Schema.safeParse(homeWidget).success).toBe(true);
    expect(validateExternalManifest(homeWidget)).toBe(true);
    const sessionHomeWidget = {
      ...valid,
      contributes: { ui: { ...valid.contributes.ui, views: [{
        ...valid.contributes.ui.views[0], home: { default: 'shown' },
      }] } },
    } as const;
    expect(PluginManifestV2Schema.safeParse(sessionHomeWidget).success).toBe(true);
    expect(validateExternalManifest(sessionHomeWidget)).toBe(true);
    expect(PluginManifestV2Schema.safeParse({
      ...homeWidget,
      contributes: { ui: { ...homeWidget.contributes.ui, views: [{
        ...homeWidget.contributes.ui.views[0], container: 'unsupportedWidget',
      }] } },
    }).success).toBe(false);

    for (const view of [
      { ...valid.contributes.ui.views[0], target: { kind: 'project' } },
      { ...valid.contributes.ui.views[0], instancePolicy: 'singleton' },
      { ...valid.contributes.ui.views[0], home: { default: 'unsupported' } },
    ]) {
      const invalid = {
        ...valid,
        contributes: { ui: { ...valid.contributes.ui, views: [view] } },
      };
      expect(PluginManifestV2Schema.safeParse(invalid).success).toBe(false);
      expect(validateExternalManifest(invalid)).toBe(false);
    }
  });

  it('keeps targeted protocol identifier admission aligned between the executable and generated manifest schemas', () => {
    const qualifiedProtocol = {
      ...validManifest,
      contributes: {
        pluginContributionPoints: [{
          id: 'providers',
          protocols: [{
            id: 'happier.channels/providers',
            version: 1,
            operations: {
              setup: {
                required: true,
                input: { kind: 'contributorDefined' },
                resultSchema: { type: 'object' },
                action: { surfaces: ['plugin'], dangerLevel: 'safe' },
              },
            },
          }],
        }],
      },
    };

    expect(PluginManifestV2Schema.safeParse(qualifiedProtocol).success).toBe(true);
    expect(validateExternalManifest(qualifiedProtocol)).toBe(true);

    for (const id of [
      'happier.channels.providers',
      'happier..channels/providers',
      'happier.channels//providers',
      'happier.channels/providers.',
    ]) {
      const malformed = {
        ...qualifiedProtocol,
        contributes: {
          pluginContributionPoints: [{
            ...qualifiedProtocol.contributes.pluginContributionPoints[0],
            protocols: [{
              ...qualifiedProtocol.contributes.pluginContributionPoints[0].protocols[0],
              id,
            }],
          }],
        },
      };
      expect(PluginManifestV2Schema.safeParse(malformed).success, id).toBe(false);
      expect(validateExternalManifest(malformed), id).toBe(false);
    }
  });

  it('keeps targeted operation-role keys aligned between manifest points and contributor bindings', () => {
    const operation = {
      required: true,
      input: { kind: 'contributorDefined' },
      resultSchema: { type: 'object' },
      action: { surfaces: ['plugin'], dangerLevel: 'safe' },
    };
    const valid = {
      ...validManifest,
      contributes: {
        pluginContributionPoints: [{
          id: 'providers',
          protocols: [{
            id: 'happier.channels/providers',
            version: 1,
            operations: { connectionTest: operation },
          }],
        }],
        targetedPluginContributions: [{
          id: 'provider',
          target: { pluginId: 'happier.channels', pointId: 'providers' },
          protocol: { id: 'happier.channels/providers', version: 1 },
          operations: { connectionTest: 'arbitrary-action' },
        }],
      },
    };

    expect(PluginManifestV2Schema.safeParse(valid).success).toBe(true);
    expect(validateExternalManifest(valid)).toBe(true);

    for (const role of [
      'connection Test',
      'connection\\Test',
      '../connectionTest',
      'ConnectionTest',
      `a${'a'.repeat(256)}`,
    ]) {
      const invalidPoint = {
        ...valid,
        contributes: {
          ...valid.contributes,
          pluginContributionPoints: [{
            ...valid.contributes.pluginContributionPoints[0],
            protocols: [{
              ...valid.contributes.pluginContributionPoints[0].protocols[0],
              operations: { [role]: operation },
            }],
          }],
        },
      };
      const invalidContributor = {
        ...valid,
        contributes: {
          ...valid.contributes,
          targetedPluginContributions: [{
            ...valid.contributes.targetedPluginContributions[0],
            operations: { [role]: 'arbitrary-action' },
          }],
        },
      };

      expect(PluginManifestV2Schema.safeParse(invalidPoint).success, `point:${role}`).toBe(false);
      expect(validateExternalManifest(invalidPoint), `point:${role}`).toBe(false);
      expect(PluginManifestV2Schema.safeParse(invalidContributor).success, `contributor:${role}`).toBe(false);
      expect(validateExternalManifest(invalidContributor), `contributor:${role}`).toBe(false);
    }
  });

  it('structurally rejects arbitrary Action-form option sources at both author boundaries', () => {
    const invalid = {
      ...validManifest,
      contributes: {
        actions: [{
          ...validManifest.contributes.actions[0],
          inputHints: {
            fields: [{
              path: 'credentialRef',
              title: { fallback: 'Account' },
              widget: 'select',
              optionsSourceId: 'arbitrary.plugin.source',
            }],
          },
        }],
      },
    };

    expect(PluginManifestV2Schema.safeParse(invalid).success).toBe(false);
    expect(validateExternalManifest(invalid)).toBe(false);
  });

  it('rejects the removed tools contribution family at canonical and generated boundaries', () => {
    const invalidTool = {
      ...validManifest,
      contributes: {
        tools: [{
          id: 'connected-account-tool',
          name: 'connected_account_tool',
          title: 'Connected Account tool',
          action: 'run',
          inputHints: {
            fields: [{
              path: 'credentialRef',
              title: { fallback: 'Account' },
              widget: 'select',
              connectedAccountOptions: true,
            }],
          },
        }],
      },
    };

    expect(PluginManifestV2Schema.safeParse(invalidTool).success).toBe(false);
    expect(validateExternalManifest(invalidTool)).toBe(false);
  });

  it('admits only direct V2 UI destinations at both the canonical and generated manifest boundaries', () => {
    const direct = {
      ...validManifest,
      contributes: {
        ui: {
          renderers: [{
            id: 'session-summary',
            kind: 'declarative',
            root: { kind: 'text', text: 'Session summary' },
          }],
          views: [{
            id: 'session-summary-pane',
            container: 'rightPane',
            target: { kind: 'session' },
            renderer: 'session-summary',
          }],
        },
      },
    };
    const legacyBinding = {
      ...direct,
      contributes: {
        ui: {
          ...direct.contributes.ui,
          views: [{
            ...direct.contributes.ui.views[0],
            binding: { placement: 'session.preview' },
          }],
        },
      },
    };

    expect(PluginManifestV2Schema.safeParse(direct).success).toBe(true);
    expect(validateExternalManifest(direct)).toBe(true);
    expect(PluginManifestV2Schema.safeParse(legacyBinding).success).toBe(false);
    expect(validateExternalManifest(legacyBinding)).toBe(false);
  });

  it('keeps placement and app-page columns identical in canonical and generated authoring schemas', () => {
    const page = {
      ...manifestForDestinationBindingSlot(PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1.find(
        (slot) => slot.container === 'appPage' && slot.targetKind === 'app',
      )!),
    };
    const withView = (view: Record<string, unknown>) => ({
      ...page,
      contributes: {
        ...page.contributes,
        ui: { ...page.contributes.ui, views: [view] },
      },
    });
    const original = page.contributes.ui.views[0]!;
    for (const [view, accepted] of [
      [{ ...original, placement: { kind: 'rail' }, column: { renderer: 'slot-renderer' } }, true],
      [{ ...original, placement: { kind: 'column', column: 'projects' } }, true],
      [{ ...original, obsoletePlacement: 'navigation' }, false],
      [{ ...original, placement: { kind: 'column', column: 'Bad Column' } }, false],
    ] as const) {
      const candidate = withView(view);
      expect(PluginManifestV2Schema.safeParse(candidate).success).toBe(accepted);
      expect(validateExternalManifest(candidate)).toBe(accepted);
    }
    const appTab = manifestForDestinationBindingSlot(PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1.find(
      (slot) => slot.container === 'rightSidebarTab' && slot.targetKind === 'app',
    )!);
    const appTabWithPlacement = {
      ...appTab,
      contributes: {
        ...appTab.contributes,
        ui: {
          ...appTab.contributes.ui,
          views: [{ ...appTab.contributes.ui.views[0]!, placement: { kind: 'rail' } }],
        },
      },
    };
    expect(PluginManifestV2Schema.safeParse(appTabWithPlacement).success).toBe(true);
    expect(validateExternalManifest(appTabWithPlacement)).toBe(true);
  });

  it('derives every Registry binding row into the generated author schema and rejects an unsupported pair', () => {
    for (const slot of PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1) {
      const manifestForSlot = manifestForDestinationBindingSlot(slot);
      expect(PluginManifestV2Schema.safeParse(manifestForSlot).success, `${slot.container}/${slot.targetKind}`).toBe(true);
      expect(validateExternalManifest(manifestForSlot), `${slot.container}/${slot.targetKind}`).toBe(true);
    }

    const unsupported = {
      ...manifestForDestinationBindingSlot(PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1[0]!),
      contributes: {
        ui: {
          renderers: [{
            id: 'slot-renderer',
            kind: 'declarative',
            root: { kind: 'text', text: 'Slot' },
          }],
          views: [{
            id: 'unsupported-view',
            container: 'appPage',
            target: { kind: 'session' },
            renderer: 'slot-renderer',
          }],
        },
      },
    };

    expect(PluginManifestV2Schema.safeParse(unsupported).success).toBe(false);
    expect(validateExternalManifest(unsupported)).toBe(false);
  });

  it.each(['rightPane', 'detailsPane', 'bottomPane'] as const)(
    'rejects the unsupported App whole-pane destination %s at both author boundaries',
    (container) => {
      const unsupported = {
        ...validManifest,
        contributes: {
          ui: {
            renderers: [{
              id: 'app-whole-pane-renderer',
              kind: 'declarative',
              root: { kind: 'text', text: 'Unsupported App whole pane' },
            }],
            views: [{
              id: 'app-whole-pane-view',
              container,
              target: { kind: 'app' },
              renderer: 'app-whole-pane-renderer',
            }],
          },
        },
      };

      expect(PluginManifestV2Schema.safeParse(unsupported).success).toBe(false);
      expect(validateExternalManifest(unsupported)).toBe(false);
    },
  );

  it('admits page header actions only on appPage at both author boundaries', () => {
    const headerAction = {
      id: 'refresh',
      title: 'Refresh',
      command: { kind: 'executeAction', action: 'refresh-activity' },
    };
    const manifestWithHeaderActions = (
      slot: typeof PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1[number],
    ) => {
      const base = manifestForDestinationBindingSlot(slot);
      return {
        ...base,
        contributes: {
          ui: {
            ...base.contributes.ui,
            views: base.contributes.ui.views!.map((view) => ({ ...view, headerActions: [headerAction] })),
          },
        },
      };
    };

    for (const slot of PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1) {
      if (slot.container === 'settingsPage') continue;
      const candidate = manifestWithHeaderActions(slot);
      const admitted = slot.container === 'appPage';
      const label = `${slot.container}/${slot.targetKind}`;
      expect(PluginManifestV2Schema.safeParse(candidate).success, label).toBe(admitted);
      // The generated authoring schema is the external editor's only source of
      // truth. It must reject exactly what the canonical parser rejects.
      expect(validateExternalManifest(candidate), label).toBe(admitted);
    }
  });

  it('keeps Settings pages out of ui.views at both canonical and generated boundaries', () => {
    const settingsPageAsView = {
      ...validManifest,
      contributes: {
        ui: {
          renderers: [{
            id: 'settings-renderer',
            kind: 'declarative',
            root: { kind: 'text', text: 'Settings' },
          }],
          views: [{
            id: 'settings',
            container: 'settingsPage',
            target: { kind: 'app' },
            renderer: 'settings-renderer',
          }],
        },
      },
    };

    expect(PluginManifestV2Schema.safeParse(settingsPageAsView).success).toBe(false);
    expect(validateExternalManifest(settingsPageAsView)).toBe(false);
  });

  it('rejects duplicate Connected Account materialization kinds at the generated schema boundary', () => {
    const invalid = {
      ...validManifest,
      hostAccess: {
        required: [{
          id: 'accounts',
          capability: 'connectedAccounts',
          reason: 'Use the selected account',
          scope: {
            serviceRefs: ['account'],
            operations: ['use'],
            materializationKinds: ['files', 'files'],
          },
        }],
        optional: [],
      },
      contributes: {
        actions: [{
          ...validManifest.contributes.actions[0],
          hostAccess: ['accounts'],
        }],
      },
    } as const;
    expect(PluginManifestV2Schema.safeParse(invalid).success).toBe(false);
    expect(validateExternalManifest(invalid)).toBe(false);
  });

  it("rejects Connected Account materialization kinds without 'use' at the generated schema boundary", () => {
    const invalid = {
      ...validManifest,
      hostAccess: {
        required: [{
          id: 'accounts',
          capability: 'connectedAccounts',
          reason: 'Select an account without credential disclosure',
          scope: {
            serviceRefs: ['account'],
            operations: ['select'],
            materializationKinds: ['files'],
          },
        }],
        optional: [],
      },
      contributes: {
        actions: [{
          ...validManifest.contributes.actions[0],
          hostAccess: ['accounts'],
        }],
      },
    } as const;
    expect(PluginManifestV2Schema.safeParse(invalid).success).toBe(false);
    expect(validateExternalManifest(invalid)).toBe(false);
  });

  it('rejects empty operation-specific MCP reference families at the generated schema boundary', () => {
    const mcpManifest = (scope: Readonly<Record<string, unknown>>) => ({
      ...validManifest,
      hostAccess: {
        required: [{
          id: 'mcp',
          capability: 'mcp',
          reason: 'Use selected MCP capabilities',
          scope,
        }],
        optional: [],
      },
    });

    for (const invalid of [
      mcpManifest({ serverRefs: [], operations: ['listTools'] }),
      mcpManifest({ discoverySourceRefs: [], operations: ['discover'] }),
    ]) {
      expect(PluginManifestV2Schema.safeParse(invalid).success).toBe(false);
      expect(validateExternalManifest(invalid)).toBe(false);
    }
  });

  it('describes a declarative renderer root to editors as strictly as the host reads it', () => {
    const withRoot = (root: Readonly<Record<string, unknown>>) => ({
      ...validManifest,
      contributes: { ui: { renderers: [{ id: 'summary', kind: 'declarative', root }] } },
    });
    const nested = withRoot({ kind: 'stack', children: [{ kind: 'group', children: [{ kind: 'text', text: 'Ready' }] }] });
    const misspelled = withRoot({ kind: 'stack', children: [{ kind: 'group', children: [{ kind: 'text', txt: 'Ready' }] }] });

    expect(PluginManifestV2Schema.safeParse(nested).success).toBe(true);
    expect(validateExternalManifest(nested)).toBe(true);
    expect(PluginManifestV2Schema.safeParse(misspelled).success).toBe(false);
    expect(validateExternalManifest(misspelled)).toBe(false);
  });

  it('keeps the published happier.dev schema synchronized with the canonical owner', async () => {
    const published = JSON.parse(await readFile(
      new URL('../../../../../apps/website/public/schemas/plugin-manifest-v2.json', import.meta.url),
      'utf8',
    )) as unknown;

    expect(published).toEqual(createPluginManifestJsonSchemaV2());
  });
});
