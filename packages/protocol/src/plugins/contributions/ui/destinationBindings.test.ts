import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import * as surfaceRegistry from './surfaceRegistry.js';
import * as tokens from './tokens.js';
import {
  matchesPluginUiDestinationBindingV1,
  normalizePluginUiDestinationBindingV1,
  normalizePluginUiSettingsPageBindingV1,
  PluginUiDestinationBindingV1Schema,
  selectPluginUiRendererChainMemberV1,
  selectPluginUiDestinationBindingRendererV1,
} from './surfaceRegistry.js';
import type { PluginUiDestinationBindingV1 } from './surfaceRegistry.js';
import {
  PluginUiContributionsV2Schema,
  PluginUiDestinationBadgeV1Schema,
  PluginUiRendererV2Schema,
  PluginUiViewV2Schema,
} from './v2.js';
import type { PluginUiViewV2Input } from './v2.js';
import type { PluginUiPageHeaderActionV1Input } from './sessionHeaderActions.js';
import { PluginSurfaceTargetV1Schema } from './surfaceTargets.js';

if (false) {
  const acceptedMachinePage: PluginUiViewV2Input = {
    id: 'machine-tools', renderer: 'machine-renderer', container: 'appPage',
    target: { kind: 'machine', serverIdPath: '/serverId', machineIdPath: '/machineId' },
  };
  // @ts-expect-error Services-panel context cannot declare a Machine app page.
  const rejectedServicesPage: PluginUiViewV2Input = { id: 'service-tools', renderer: 'machine-renderer', container: 'appPage', target: { kind: 'services' } };
  void [acceptedMachinePage, rejectedServicesPage];

  const acceptedHomeWidget: PluginUiViewV2Input = { sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' },
    id: 'home', renderer: 'native', container: 'widget', target: { kind: 'app' },
    home: { default: 'shown' },
  };
  // @ts-expect-error Session widget declarations require an exact typed Session input.
  const rejectedSessionHomeWidget: PluginUiViewV2Input = { sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' },
    id: 'board', renderer: 'native', container: 'widget', target: { kind: 'session' },
    home: { default: 'shown' },
  };
  void acceptedHomeWidget;
  void rejectedSessionHomeWidget;
  const acceptedMultiplePane: PluginUiViewV2Input = {
    id: 'accepted-multiple-pane',
    renderer: 'compare-renderer',
    container: 'rightPane',
    target: { kind: 'session' },
    instancePolicy: 'multiple',
  };
  const rejectedMultipleRightSidebar: PluginUiViewV2Input = {
    id: 'rejected-multiple-right-sidebar',
    renderer: 'compare-renderer',
    container: 'rightSidebarTab',
    target: { kind: 'session' },
    // @ts-expect-error right-sidebar tabs have no bounded instance-key launcher.
    instancePolicy: 'multiple',
  };

  const pageHeaderActions: PluginUiPageHeaderActionV1Input[] = [{
    id: 'refresh',
    title: 'Refresh',
    command: { kind: 'executeAction', action: 'refresh-activity' },
  }];
  const acceptedAppPageHeaderActions: PluginUiViewV2Input = {
    id: 'accepted-app-page-header-actions',
    renderer: 'compare-renderer',
    container: 'appPage',
    target: { kind: 'app' },
    headerActions: pageHeaderActions,
  };
  const rejectedPaneHeaderActions: PluginUiViewV2Input = {
    id: 'rejected-pane-header-actions',
    renderer: 'compare-renderer',
    container: 'rightPane',
    target: { kind: 'session' },
    // @ts-expect-error page header actions are an appPage container capability.
    headerActions: pageHeaderActions,
  };
  const acceptedEmptyPaneHeaderActions: PluginUiViewV2Input = {
    id: 'accepted-empty-pane-header-actions',
    renderer: 'compare-renderer',
    container: 'rightPane',
    target: { kind: 'session' },
    headerActions: [],
  };

  void [
    acceptedMultiplePane,
    rejectedMultipleRightSidebar,
    acceptedAppPageHeaderActions,
    rejectedPaneHeaderActions,
    acceptedEmptyPaneHeaderActions,
  ];
}

/**
 * The declaration cases above are the ONLY statement of the representable
 * authoring grammar at the TypeScript layer, and the package `tsconfig.json`
 * excludes every `.test.ts` file — so no compiler read them and every
 * `@ts-expect-error` in this file was unfalsifiable. Typecheck the file here
 * instead: a directive that stops matching a real error reports TS2578, and a
 * grammar that stops rejecting an unadmitted declaration reports it too.
 */
function typeCheckThisFile(): readonly string[] {
  const repositoryRoot = fileURLToPath(new URL('../../../../../../', import.meta.url));
  const configPath = fileURLToPath(new URL('../../../../tsconfig.json', import.meta.url));
  const sourcePath = fileURLToPath(new URL('./destinationBindings.test.ts', import.meta.url));
  const scratch = mkdtempSync(join(tmpdir(), 'happier-destination-declarations-'));
  try {
    symlinkSync(join(repositoryRoot, 'node_modules'), join(scratch, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir');
    const projectPath = join(scratch, 'tsconfig.json');
    writeFileSync(projectPath, JSON.stringify({
      extends: configPath,
      compilerOptions: {
        noEmit: true, declaration: false, declarationMap: false,
        composite: false, incremental: false,
      },
      files: [sourcePath, fileURLToPath(new URL('../../../auth/tr46.d.ts', import.meta.url))],
      include: [],
    }));
    const result = spawnSync(process.execPath, [
      join(repositoryRoot, 'scripts/workspaces/runTypeScriptCli.mjs'),
      '--project', projectPath, '--pretty', 'false',
    ], { cwd: repositoryRoot, encoding: 'utf8' });
    if (result.error) throw result.error;
    if (result.status === 0) return [];
    return [result.stdout, result.stderr, `Compiler exit: ${result.status ?? result.signal}`];
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

describe('plugin UI destination declaration grammar', () => {
  it('rejects an unadmitted declaration at the TypeScript layer too', () => {
    expect(typeCheckThisFile()).toEqual([]);
  }, 180_000);
});

describe('plugin UI destination binding normalization', () => {
  it('admits an Environment app page without letting its manifest supply a different Environment', () => {
    const declaration = {
      id: 'environment-details', renderer: 'details', container: 'appPage',
      target: { kind: 'deploymentEnvironment' },
    };
    expect(PluginUiViewV2Schema.safeParse(declaration).success).toBe(true);
    expect(normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.deployments', destinationId: declaration.id, rendererId: declaration.renderer,
      container: declaration.container, target: declaration.target,
    })).toMatchObject({
      container: 'appPage', targetKind: 'deploymentEnvironment',
      target: declaration.target, surfaceContextPlacement: 'deploymentEnvironmentSurface',
    });
    expect(PluginUiViewV2Schema.safeParse({
      ...declaration, target: { ...declaration.target, environmentId: 'another-environment' },
    }).success).toBe(false);
  });

  it('admits a public Machine page through the registry without accepting Services-panel masquerades', () => {
    const declaration = {
      id: 'machine-tools', renderer: 'machine-renderer', container: 'appPage',
      target: { kind: 'machine', serverIdPath: '/serverId', machineIdPath: '/machineId' },
    };
    expect(PluginUiViewV2Schema.safeParse(declaration).success).toBe(true);
    const binding = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.machine-tools', destinationId: declaration.id,
      rendererId: declaration.renderer, container: declaration.container, target: declaration.target,
    });
    expect(binding).toMatchObject({
      container: 'appPage', targetKind: 'machine', target: declaration.target,
      surfaceContextPlacement: 'machineSurface', instancePolicy: 'singleton',
    });
    expect(PluginUiDestinationBindingV1Schema.safeParse(binding).success).toBe(true);
    for (const target of [{ kind: 'services' }, { ...declaration.target, sessionIdPath: '/sessionId' }]) {
      expect(PluginUiViewV2Schema.safeParse({ ...declaration, target }).success).toBe(false);
    }
    expect(PluginUiViewV2Schema.safeParse({ ...declaration, container: 'servicesPanel' }).success).toBe(false);
    expect(PluginUiViewV2Schema.safeParse({ ...declaration, container: 'rightSidebarTab' }).success).toBe(false);
    expect(PluginUiViewV2Schema.safeParse({ ...declaration, target: { kind: 'services' }, container: 'servicesPanel' }).success).toBe(true);
  });

  it('closes retired generic display vocabulary while retaining static destination badges', () => {
    expect(tokens).not.toHaveProperty('PluginUiThemeRoleV1Schema');
    expect(tokens).not.toHaveProperty('PluginUiBadgeVariantV1Schema');
    expect(tokens).not.toHaveProperty('PluginUiBadgeDescriptorV1Schema');
    expect(tokens).not.toHaveProperty('PluginUiSizeTokenV1Schema');
    expect(tokens.PluginUiDisplayV1Schema.safeParse({
      titleKey: 'review.title',
      themeRole: 'surface',
    }).success).toBe(false);
    expect(PluginUiDestinationBadgeV1Schema.safeParse({
      label: { key: 'review.badge.preview', fallback: 'Preview' },
      tone: 'accent',
    }).success).toBe(true);
  });

  it('accepts only a registry-normalized binding at the projection boundary', () => {
    const binding = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'review-details',
      rendererId: 'shared-renderer',
      container: 'detailsTab',
      target: { kind: 'session', sessionIdPath: '/session/id' },
    });
    const schema = (surfaceRegistry as typeof surfaceRegistry & Readonly<{
      PluginUiDestinationBindingV1Schema?: Readonly<{
        safeParse(input: unknown): Readonly<{ success: boolean }>;
      }>;
    }>).PluginUiDestinationBindingV1Schema;

    expect(binding).not.toBeNull();
    expect(schema?.safeParse(binding).success).toBe(true);
    expect(schema?.safeParse({ ...binding!, container: 'appPage' }).success).toBe(false);
    expect(binding).not.toHaveProperty('collisionDomain');
    expect(binding).not.toHaveProperty('collisionKey');
    expect(binding).not.toHaveProperty('methodCeiling');
    expect(schema?.safeParse({
      ...binding!,
      collisionDomain: { container: 'detailsTab', targetKind: 'session' },
    }).success).toBe(false);
    expect(schema?.safeParse({
      ...binding!,
      collisionKey: 'detailsTab\u0000session\u0000acme.review/review-details',
    }).success).toBe(false);
    expect(schema?.safeParse({
      ...binding!,
      platforms: ['desktop'],
    }).success).toBe(true);
    expect(schema?.safeParse({ ...binding!, platforms: ['ios'] }).success).toBe(true);
    expect(schema?.safeParse({ ...binding!, methodCeiling: ['context'] }).success).toBe(false);
    expect(schema?.safeParse({ ...binding!, platforms: ['desktop', 'desktop'] }).success).toBe(false);
    expect(schema?.safeParse({ ...binding!, platforms: [] }).success).toBe(false);
  });

  it('narrows a selector-matched unknown binding to the canonical destination contract', () => {
    const candidate: unknown = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'review-details',
      rendererId: 'shared-renderer',
      container: 'detailsTab',
      target: { kind: 'session', sessionIdPath: '/session/id' },
    });

    if (!matchesPluginUiDestinationBindingV1(candidate, {
      container: 'detailsTab',
      targetKind: 'session',
      pluginId: 'acme.review',
      rendererId: 'shared-renderer',
    })) {
      throw new Error('fixture binding must match its exact selector');
    }

    const binding: PluginUiDestinationBindingV1 = candidate;
    expect(binding.destination).toEqual({ pluginId: 'acme.review', localId: 'review-details' });
  });

  it('keeps a non-prefixed Session binding as Session instead of falling back to App', () => {
    const binding = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'review-details',
      rendererId: 'shared-renderer',
      container: 'detailsTab',
      target: { kind: 'session', sessionIdPath: '/session/id' },
      instancePolicy: 'singleton',
    });

    expect(binding).toMatchObject({
      container: 'detailsTab',
      targetKind: 'session',
      destination: { pluginId: 'acme.review', localId: 'review-details' },
      renderer: { pluginId: 'acme.review', localId: 'shared-renderer' },
    });
    expect(surfaceRegistry.resolvePluginUiDestinationBindingSlotV1(
      'detailsTab',
      'session',
    )?.collisionDomain).toEqual({
      container: 'detailsTab',
      targetKind: 'session',
    });
  });

  it('normalizes the ordered renderer chain and selects its first eligible renderer', () => {
    const binding = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'review-details',
      rendererId: 'primary-renderer',
      fallbackRendererIds: ['fallback-renderer', 'final-renderer'],
      availableRendererIds: ['primary-renderer', 'fallback-renderer', 'final-renderer'],
      container: 'detailsTab',
      target: { kind: 'session', sessionIdPath: '/session/id' },
    });

    expect(binding?.rendererChain).toEqual([
      { pluginId: 'acme.review', localId: 'primary-renderer' },
      { pluginId: 'acme.review', localId: 'fallback-renderer' },
      { pluginId: 'acme.review', localId: 'final-renderer' },
    ]);
    // Eligibility is deliberately supplied out of declaration order. The
    // registry, rather than a projection consumer, owns chain ordering.
    expect(selectPluginUiDestinationBindingRendererV1(binding!, [
      'final-renderer',
      'fallback-renderer',
    ])).toMatchObject({
      renderer: { pluginId: 'acme.review', localId: 'fallback-renderer' },
    });
    expect(selectPluginUiDestinationBindingRendererV1(binding!, ['final-renderer'])).toMatchObject({
      renderer: { pluginId: 'acme.review', localId: 'final-renderer' },
    });
    expect(selectPluginUiDestinationBindingRendererV1(binding!, [])).toBeNull();
    expect(selectPluginUiDestinationBindingRendererV1(binding!, [
      'fallback-renderer',
      'fallback-renderer',
    ])).toBeNull();
    // Targeted Surfaces reuse this selector directly: physical consumers
    // receive a daemon-selected renderer and cannot independently choose a
    // later fallback from the admitted declaration chain.
    expect(selectPluginUiRendererChainMemberV1(binding!.rendererChain, [
      'final-renderer',
      'fallback-renderer',
    ])).toEqual({ pluginId: 'acme.review', localId: 'fallback-renderer' });
    expect(normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'missing-renderer',
      rendererId: 'primary-renderer',
      fallbackRendererIds: ['missing-renderer'],
      availableRendererIds: ['primary-renderer'],
      container: 'detailsTab',
      target: { kind: 'session', sessionIdPath: '/session/id' },
    })).toBeNull();
  });

  it('rejects an unsupported container/target pair instead of coercing the target', () => {
    const binding = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'wrong-target',
      rendererId: 'shared-renderer',
      container: 'appPage',
      target: { kind: 'services' },
      instancePolicy: 'singleton',
    });

    expect(binding).toBeNull();
  });

  it('admits multiple only for registry slots with bounded instance-keyed pane or details hosts', () => {
    const normalizeMultiple = (container: string, target: unknown) => (
      normalizePluginUiDestinationBindingV1({
        pluginId: 'acme.review',
        destinationId: 'compare-reviews',
        rendererId: 'compare-renderer',
        container,
        target,
        instancePolicy: 'multiple',
      })
    );
    const parseMultipleView = (container: string, target: unknown) => (
      PluginUiViewV2Schema.safeParse({
        id: 'compare-reviews',
        renderer: 'compare-renderer',
        container,
        target,
        instancePolicy: 'multiple',
      }).success
    );

    for (const { container, target } of [
      { container: 'appPage', target: { kind: 'app' } },
      { container: 'rightSidebarTab', target: { kind: 'app' } },
      { container: 'rightSidebarTab', target: { kind: 'session', sessionIdPath: '/session/id' } },
      { container: 'rightSidebarTab', target: { kind: 'project', projectIdPath: '/project/id' } },
      { container: 'browserPanel', target: { kind: 'browser', browserViewIdPath: '/browser/id' } },
      { container: 'servicesPanel', target: { kind: 'services' } },
    ]) {
      expect(parseMultipleView(container, target)).toBe(false);
      expect(normalizeMultiple(container, target)).toBeNull();
    }

    for (const { container, target } of [
      { container: 'rightPane', target: { kind: 'session', sessionIdPath: '/session/id' } },
      { container: 'rightPane', target: { kind: 'project', projectIdPath: '/project/id' } },
      { container: 'detailsTab', target: { kind: 'session', sessionIdPath: '/session/id' } },
      { container: 'detailsTab', target: { kind: 'project', projectIdPath: '/project/id' } },
      { container: 'detailsPane', target: { kind: 'session', sessionIdPath: '/session/id' } },
      { container: 'detailsPane', target: { kind: 'project', projectIdPath: '/project/id' } },
      { container: 'bottomPane', target: { kind: 'session', sessionIdPath: '/session/id' } },
      { container: 'bottomPane', target: { kind: 'project', projectIdPath: '/project/id' } },
    ]) {
      expect(parseMultipleView(container, target)).toBe(true);
      expect(normalizeMultiple(container, target)).not.toBeNull();
    }

    const singletonSidebar = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'sidebar-review',
      rendererId: 'compare-renderer',
      container: 'rightSidebarTab',
      target: { kind: 'session', sessionIdPath: '/session/id' },
    });
    const settings = normalizePluginUiSettingsPageBindingV1({
      pluginId: 'acme.review',
      pageId: 'review-settings',
      rendererId: 'compare-renderer',
    });

    expect(PluginUiDestinationBindingV1Schema.safeParse({
      ...singletonSidebar!,
      instancePolicy: 'multiple',
    }).success).toBe(false);
    expect(PluginUiDestinationBindingV1Schema.safeParse({
      ...settings!,
      instancePolicy: 'multiple',
    }).success).toBe(false);
  });

  it('allows one renderer to back separate admitted bindings without merging their targets', () => {
    const session = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'session-review',
      rendererId: 'shared-renderer',
      container: 'rightSidebarTab',
      target: { kind: 'session', sessionIdPath: '/session/id' },
      instancePolicy: 'singleton',
    });
    const project = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'project-review',
      rendererId: 'shared-renderer',
      container: 'rightSidebarTab',
      target: { kind: 'project', projectIdPath: '/project/id' },
      instancePolicy: 'singleton',
    });

    expect(session?.renderer).toEqual(project?.renderer);
    expect(session?.targetKind).toBe('session');
    expect(project?.targetKind).toBe('project');
    expect(session?.target).toEqual({ kind: 'session', sessionIdPath: '/session/id' });
    expect(project?.target).toEqual({ kind: 'project', projectIdPath: '/project/id' });
  });

  it.each(['sessionSubagentLaunch', 'sessionSubagentDetails'] as const)(
    'keeps %s as a Session-targeted inline view, never a destination binding',
    (container) => {
      const localId = container === 'sessionSubagentLaunch' ? 'subagent-launch' : 'subagent-details';
      const parsed = PluginUiViewV2Schema.safeParse({
        id: localId,
        renderer: `${localId}-renderer`,
        container,
        target: { kind: 'session' },
      });
      expect(parsed.success ? null : parsed.error.issues).toBeNull();
      expect(PluginUiViewV2Schema.safeParse({
        id: localId,
        renderer: `${localId}-renderer`,
        container,
        target: { kind: 'app' },
      }).success).toBe(false);
      expect(normalizePluginUiDestinationBindingV1({
        pluginId: 'acme.subagents',
        destinationId: localId,
        rendererId: `${localId}-renderer`,
        container,
        target: { kind: 'session' },
      })).toBeNull();
      expect(surfaceRegistry.resolvePluginUiDestinationBindingSlotV1(container, 'session')).toBeNull();
    },
  );

  it('keeps Session info sections out of destination slots', () => {
    expect(normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.sessions',
      destinationId: 'activity',
      rendererId: 'session-info-activity',
      container: 'sessionInfoSection',
      target: { kind: 'session' },
    })).toBeNull();
    expect(surfaceRegistry.resolvePluginUiDestinationBindingSlotV1(
      'sessionInfoSection',
      'session',
    )).toBeNull();
  });

  it('normalizes a Settings page through the fixed app target instead of a Settings-local target rule', () => {
    expect(normalizePluginUiSettingsPageBindingV1({
      pluginId: 'acme.review',
      pageId: 'review-settings',
      rendererId: 'shared-renderer',
    })).toMatchObject({
      container: 'settingsPage',
      target: { kind: 'app' },
      targetKind: 'app',
      destination: { pluginId: 'acme.review', localId: 'review-settings' },
    });
  });

  it('classifies browser and services bindings without reviving a legacy placement id', () => {
    const browser = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.browser',
      destinationId: 'inspector',
      rendererId: 'browser-hosted',
      container: 'browserPanel',
      target: { kind: 'browser', browserViewIdPath: '/browser/id' },
    });
    const services = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.services',
      destinationId: 'health',
      rendererId: 'services-hosted',
      container: 'servicesPanel',
      target: { kind: 'services' },
    });

    expect(browser).toMatchObject({
      container: 'browserPanel',
      targetKind: 'browser',
      surfaceContextPlacement: 'browserSurface',
    });
    expect(services).toMatchObject({
      container: 'servicesPanel',
      targetKind: 'services',
      surfaceContextPlacement: 'servicesSurface',
    });
    expect(browser && matchesPluginUiDestinationBindingV1(browser, {
      container: 'browserPanel',
      targetKind: 'browser',
      pluginId: 'acme.browser',
      rendererId: 'browser-hosted',
    })).toBe(true);
    expect(browser && matchesPluginUiDestinationBindingV1(browser, {
      container: 'browserPanel',
      targetKind: 'browser',
      pluginId: 'acme.other',
      rendererId: 'browser-hosted',
    })).toBe(false);
    expect(browser && matchesPluginUiDestinationBindingV1(browser, {
      container: 'servicesPanel',
      targetKind: 'services',
      pluginId: 'acme.browser',
      rendererId: 'browser-hosted',
    })).toBe(false);
  });

  it('admits phone details tabs without widening pane slots or conservative predecessor masks', () => {
    const binding = normalizePluginUiDestinationBindingV1({ pluginId: 'acme.viewer', destinationId: 'file', rendererId: 'body',
      container: 'detailsTab', target: { kind: 'project' }, instancePolicy: 'singleton' });
    const sessionBinding = normalizePluginUiDestinationBindingV1({ pluginId: 'acme.viewer', destinationId: 'entry', rendererId: 'body',
      container: 'detailsTab', target: { kind: 'session' }, instancePolicy: 'multiple' });
    const pane = normalizePluginUiDestinationBindingV1({ pluginId: 'acme.viewer', destinationId: 'panel', rendererId: 'body',
      container: 'detailsPane', target: { kind: 'project' } });
    if (!binding || !sessionBinding || !pane) throw new Error('Destination fixture must normalize');
    const runtime = { platform: 'web' as const, formFactor: 'phone' as const };
    for (const detailsTab of [binding, sessionBinding]) {
      expect(detailsTab.platforms).toEqual(expect.arrayContaining(['desktop', 'web', 'ios', 'android']));
      expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({ binding: detailsTab, ...runtime })).toBe(true);
      expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({ binding: detailsTab,
        platform: 'ios', formFactor: 'phone' })).toBe(true);
      expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({ binding: detailsTab,
        platform: 'android', formFactor: 'phone' })).toBe(true);
    }
    expect(surfaceRegistry.isPluginUiSurfaceBindingAdmittedAtRuntimeV1({ binding, ...runtime, hostPurpose: 'openableContentViewer' })).toBe(true);
    expect(surfaceRegistry.isPluginUiSurfaceBindingAdmittedAtRuntimeV1({ binding, ...runtime, platform: 'ios', hostPurpose: 'openableContentViewer' })).toBe(true);
    expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({ binding: pane, ...runtime, hostPurpose: 'openableContentViewer' })).toBe(false);
    expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({ binding: { ...binding, platforms: ['desktop'] },
      ...runtime, hostPurpose: 'openableContentViewer' })).toBe(false);
    const predecessor = { ...binding, platforms: ['desktop', 'web'] as const };
    expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({ binding: predecessor, ...runtime })).toBe(true);
    expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({ binding: predecessor,
      platform: 'ios', formFactor: 'phone' })).toBe(false);
    expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({ binding: predecessor,
      platform: 'ios', formFactor: 'tablet' })).toBe(true);
  });

  it('admits desktop/tablet pane bindings only at the observed tablet form factor', () => {
    const desktopPane = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'session-review',
      rendererId: 'review-renderer',
      container: 'rightPane',
      target: { kind: 'session' },
    });
    const detailsPane = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'session-details',
      rendererId: 'review-renderer',
      container: 'detailsPane',
      target: { kind: 'session' },
    });
    const bottomPane = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'session-bottom',
      rendererId: 'review-renderer',
      container: 'bottomPane',
      target: { kind: 'session' },
    });
    const sessionSidebar = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.review',
      destinationId: 'session-sidebar',
      rendererId: 'review-renderer',
      container: 'rightSidebarTab',
      target: { kind: 'session' },
    });
    const browser = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.browser',
      destinationId: 'inspector',
      rendererId: 'browser-hosted',
      container: 'browserPanel',
      target: { kind: 'browser', browserViewIdPath: '/browser/id' },
    });
    const services = normalizePluginUiDestinationBindingV1({
      pluginId: 'acme.services',
      destinationId: 'health',
      rendererId: 'services-hosted',
      container: 'servicesPanel',
      target: { kind: 'services' },
    });
    const registryAdmission = surfaceRegistry as typeof surfaceRegistry & Readonly<{
      isPluginUiDestinationBindingPotentiallySupportedOnPlatformV1?: (
        binding: NonNullable<typeof desktopPane>,
        platform: 'android' | 'desktop' | 'ios' | 'web',
      ) => boolean;
      isPluginUiDestinationBindingAdmittedAtRuntimeV1?: (input: Readonly<{
        binding: NonNullable<typeof desktopPane>;
        platform: 'android' | 'desktop' | 'ios' | 'web';
        formFactor: 'phone' | 'tablet';
      }>) => boolean;
    }>;

    expect(desktopPane).not.toBeNull();
    expect(detailsPane).not.toBeNull();
    expect(bottomPane).not.toBeNull();
    expect(sessionSidebar).not.toBeNull();
    expect(browser).not.toBeNull();
    expect(services).not.toBeNull();
    expect(registryAdmission.isPluginUiDestinationBindingPotentiallySupportedOnPlatformV1)
      .toBeTypeOf('function');
    expect(registryAdmission.isPluginUiDestinationBindingAdmittedAtRuntimeV1)
      .toBeTypeOf('function');
    expect(registryAdmission.isPluginUiDestinationBindingPotentiallySupportedOnPlatformV1?.(desktopPane!, 'ios'))
      .toBe(true);
    for (const paneBinding of [desktopPane, detailsPane, bottomPane]) {
      if (!paneBinding) continue;
      expect(registryAdmission.isPluginUiDestinationBindingAdmittedAtRuntimeV1?.({
        binding: paneBinding,
        platform: 'web',
        formFactor: 'tablet',
      })).toBe(true);
      expect(registryAdmission.isPluginUiDestinationBindingAdmittedAtRuntimeV1?.({
        binding: paneBinding,
        platform: 'web',
        formFactor: 'phone',
      })).toBe(false);
      expect(registryAdmission.isPluginUiDestinationBindingAdmittedAtRuntimeV1?.({
        binding: paneBinding,
        platform: 'ios',
        formFactor: 'tablet',
      })).toBe(true);
      expect(registryAdmission.isPluginUiDestinationBindingAdmittedAtRuntimeV1?.({
        binding: paneBinding,
        platform: 'ios',
        formFactor: 'phone',
      })).toBe(false);
    }
    expect(registryAdmission.isPluginUiDestinationBindingAdmittedAtRuntimeV1?.({
      binding: sessionSidebar!,
      platform: 'android',
      formFactor: 'phone',
    })).toBe(true);
    expect(browser?.platforms).toEqual(expect.arrayContaining(['ios', 'android']));
    expect(services?.platforms).toEqual(expect.arrayContaining(['ios', 'android']));
  });

});

describe('V2 destination declarations', () => {
  const sessionView = {
    id: 'review-details',
    container: 'detailsTab',
    target: { kind: 'session', sessionIdPath: '/session/id' },
    renderer: 'shared-renderer',
  } as const;

  it('accepts the registry-owned container and target declaration, not a placement id', () => {
    expect(PluginUiViewV2Schema.safeParse(sessionView).success).toBe(true);
    expect(PluginUiViewV2Schema.safeParse({
      ...sessionView,
      placement: 'session.details',
    }).success).toBe(false);
  });

  it('does not retain workspace as a public plugin surface target', () => {
    expect(PluginSurfaceTargetV1Schema.safeParse({
      kind: 'workspace',
      workspaceRefIdPath: '/workspace/id',
    }).success).toBe(false);
  });

  it('rejects a declared unsupported target/container cross-product', () => {
    expect(PluginUiViewV2Schema.safeParse({
      ...sessionView,
      container: 'appPage',
      target: { kind: 'services' },
    }).success).toBe(false);
  });

  it('rejects a renderer fallback chain that re-enters, repeats, or references an absent renderer', () => {
    const primary = {
      id: 'primary-renderer',
      kind: 'declarative',
      root: { kind: 'text', text: 'Primary' },
    } as const;
    const fallback = {
      id: 'fallback-renderer',
      kind: 'declarative',
      root: { kind: 'text', text: 'Fallback' },
    } as const;

    expect(PluginUiViewV2Schema.safeParse({
      ...sessionView,
      renderer: 'primary-renderer',
      fallbackRenderers: ['primary-renderer'],
    }).success).toBe(false);
    expect(PluginUiViewV2Schema.safeParse({
      ...sessionView,
      renderer: 'primary-renderer',
      fallbackRenderers: ['fallback-renderer', 'fallback-renderer'],
    }).success).toBe(false);
    // The contribution schema owns fallback-chain shape, not cross-family
    // reference classification. Manifest ingestion resolves this id through
    // the contribution catalog and reports dangling/wrong-family precisely.
    expect(PluginUiContributionsV2Schema.safeParse({
      renderers: [primary, fallback],
      views: [{
        ...sessionView,
        renderer: 'primary-renderer',
        fallbackRenderers: ['missing-renderer'],
      }],
    }).success).toBe(true);
    expect(PluginUiContributionsV2Schema.safeParse({
      renderers: [primary, fallback],
      views: [{
        ...sessionView,
        renderer: 'primary-renderer',
        fallbackRenderers: ['fallback-renderer'],
      }],
    }).success).toBe(true);
  });

  it('keeps requiredHostMethods executable-only and retires remote hosted-web URLs', () => {
    expect(PluginUiRendererV2Schema.safeParse({
      id: 'declarative',
      kind: 'declarative',
      root: { kind: 'text', text: 'Review' },
      requiredHostMethods: ['openSurface'],
    }).success).toBe(false);
    expect(PluginUiRendererV2Schema.safeParse({
      id: 'native',
      kind: 'reactNative',
      artifact: 'review-native',
      requiredHostMethods: ['openSurface'],
    }).success).toBe(true);
    expect(PluginUiRendererV2Schema.safeParse({
      id: 'hosted',
      kind: 'hostedWeb',
      source: {
        kind: 'url',
        url: 'https://example.test/plugin',
        allowedOrigins: ['https://example.test'],
      },
    }).success).toBe(false);
  });
});

describe('embedded widget role', () => {
  const widgetView = Object.freeze({ sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' },
    id: 'review-status-widget',
    container: 'widget',
    target: { kind: 'session' },
    inputs: { fields: [{ path: 'session', title: 'Session', widget: 'json', required: true }] },
    inputSchema: { type: 'object', properties: { session: { type: 'object' } }, required: ['session'], additionalProperties: false },
    sessionInputPath: 'session',
    renderer: 'review-native',
    fallbackRenderers: ['review-web'],
    title: 'Review status',
  });

  it('admits one widget role for Session and App with physical-host-neutral defaults', () => {
    const session = { ...widgetView, container: 'widget' };
    const { sessionInputPath: _sessionInputPath, ...appInput } = session;
    const app = { ...appInput, target: { kind: 'app' }, home: { default: 'shown' } };
    expect(PluginUiViewV2Schema.safeParse(session).success).toBe(true);
    expect(PluginUiViewV2Schema.safeParse(app).success).toBe(true);
    expect(PluginUiViewV2Schema.safeParse({ ...app, home: { default: 'available' } }).success).toBe(true);
    expect(PluginUiViewV2Schema.safeParse({ ...app, home: { default: 'unknown' } }).success).toBe(false);
    expect(PluginUiViewV2Schema.safeParse({ ...session, home: { default: 'shown' } }).success).toBe(true);
    expect(PluginUiViewV2Schema.safeParse({ ...widgetView, container: 'unsupportedWidget' }).success).toBe(false);
    expect(surfaceRegistry.normalizePluginUiInlineSurfaceBindingV1({
      pluginId: 'acme.widgets', surfaceId: 'home', rendererId: 'native',
      role: 'widget', target: { kind: 'app' },
    })).toMatchObject({ role: 'widget', targetKind: 'app', surfaceContextPlacement: 'appSurface' });
  });

  it('admits widget targets through the one Registry row', () => {
    const parsed = PluginUiViewV2Schema.safeParse(widgetView);
    expect(parsed.success ? null : parsed.error.issues).toBeNull();
    for (const targetKind of ['project', 'browser', 'services'] as const) {
      expect(PluginUiViewV2Schema.safeParse({
        ...widgetView,
        target: { kind: targetKind },
      }).success).toBe(false);
    }
  });

  it('admits content and fill and rejects shell-geometry presentations', () => {
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('widget', 'content'))
      .toMatchObject({ role: 'widget', targetKind: 'session', surfaceContextPlacement: 'sessionPane' });
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('widget', 'fill'))
      .toMatchObject({ role: 'widget', presentation: 'fill' });
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('widget', 'content', 'app'))
      .toMatchObject({ role: 'widget', targetKind: 'app', surfaceContextPlacement: 'appSurface' });
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('widget', 'compact')).toBeNull();
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('widget', 'inline')).toBeNull();
  });

  it('never becomes a destination, collision domain, or destination-metadata carrier', () => {
    expect(surfaceRegistry.PluginUiDestinationContainerV1Schema.safeParse('widget').success)
      .toBe(false);
    expect(surfaceRegistry.resolvePluginUiDestinationBindingSlotV1('widget', 'session'))
      .toBeNull();
    expect(normalizePluginUiDestinationBindingV1({ sizeDeclaration: { sizes: ['small', 'medium', 'wide', 'full', 'tall', 'large'], defaultSize: 'medium' },
      pluginId: 'examples.public-sdk-review-assistant',
      destinationId: 'review-status-widget',
      rendererId: 'review-native',
      container: 'widget',
      target: { kind: 'session' },
    })).toBeNull();
    expect(surfaceRegistry.PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1
      .some((slot) => (slot.container as string) === 'widget')).toBe(false);
    for (const destinationOnly of [
      { instancePolicy: 'singleton' },
      { badge: { label: 'New' } },
      { headerActions: [] },
      { placement: { kind: 'rail' } },
    ]) {
      expect(PluginUiViewV2Schema.safeParse({ ...widgetView, ...destinationOnly }).success).toBe(false);
    }
  });

  it('normalizes one inline binding whose role, target and placement come from the row', () => {
    expect(surfaceRegistry.normalizePluginUiInlineSurfaceBindingV1({
      pluginId: 'examples.public-sdk-review-assistant',
      surfaceId: 'review-status-widget',
      rendererId: 'review-native',
      fallbackRendererIds: ['review-web'],
      availableRendererIds: ['review-native', 'review-web'],
      role: 'widget',
      target: { kind: 'session' },
    })).toMatchObject({
      kind: 'inline',
      role: 'widget',
      targetKind: 'session',
      surfaceContextPlacement: 'sessionPane',
      surface: { pluginId: 'examples.public-sdk-review-assistant', localId: 'review-status-widget' },
    });
  });
});

describe('Registry-derived inline role vocabulary', () => {
  it.each(['session', 'app'] as const)('admits SCM PR content for an exact %s context without destination semantics', (kind) => {
    const view = PluginUiViewV2Schema.safeParse({ id: 'pull-request', renderer: 'pr-renderer', container: 'scmPullRequest', target: { kind } });
    expect(view.success ? null : view.error.issues).toBeNull();
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('scmPullRequest', 'content', kind)?.targetKind).toBe(kind);
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('scmPullRequest', 'fill', kind)).toBeNull();
    expect(surfaceRegistry.resolvePluginUiDestinationBindingSlotV1('scmPullRequest', kind)).toBeNull();
  });
  it('admits Session Work section content for an exact session context without destination semantics', () => {
    const view = PluginUiViewV2Schema.safeParse({
      id: 'work-tasks',
      renderer: 'work-tasks-renderer',
      container: 'sessionWorkSection',
      target: { kind: 'session' },
    });
    expect(view.success ? null : view.error.issues).toBeNull();
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('sessionWorkSection', 'content', 'session')?.targetKind).toBe('session');
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('sessionWorkSection', 'fill', 'session')).toBeNull();
    expect(surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1('sessionWorkSection', 'content', 'app')).toBeNull();
    expect(surfaceRegistry.resolvePluginUiDestinationBindingSlotV1('sessionWorkSection', 'session')).toBeNull();
    expect(surfaceRegistry.isPluginUiAuthoredViewInlineSurfaceRoleV1('sessionWorkSection')).toBe(true);
  });
  it('derives the inline role enum from the one slot table instead of a parallel list', () => {
    expect([...surfaceRegistry.PluginUiInlineSurfaceRoleV1Schema.options].sort())
      .toEqual(Object.keys(surfaceRegistry.PLUGIN_UI_INLINE_SURFACE_SLOTS_V1).sort());
  });

  it('derives destination containers by removing exactly the Registry inline roles', () => {
    const inlineRoles = Object.keys(surfaceRegistry.PLUGIN_UI_INLINE_SURFACE_SLOTS_V1);
    const containers = surfaceRegistry.PluginUiContainerV1Schema.options as readonly string[];
    expect(inlineRoles.every((role) => containers.includes(role))).toBe(true);
    expect([...surfaceRegistry.PluginUiDestinationContainerV1Schema.options].sort())
      .toEqual(containers.filter((container) => !inlineRoles.includes(container)).sort());
  });

  it('answers authored-`ui.views` inline membership from the Registry, not a caller list', () => {
    expect(surfaceRegistry.isPluginUiAuthoredViewInlineSurfaceRoleV1('widget')).toBe(true);
    expect(surfaceRegistry.isPluginUiAuthoredViewInlineSurfaceRoleV1('sessionSubagentLaunch')).toBe(true);
    expect(surfaceRegistry.isPluginUiAuthoredViewInlineSurfaceRoleV1('sessionSubagentDetails')).toBe(true);
    expect(surfaceRegistry.isPluginUiAuthoredViewInlineSurfaceRoleV1('scmPullRequest')).toBe(true);
    // Session info sections are their own contribution family, never `ui.views`.
    expect(surfaceRegistry.isPluginUiAuthoredViewInlineSurfaceRoleV1('sessionInfoSection')).toBe(false);
    expect(surfaceRegistry.isPluginUiAuthoredViewInlineSurfaceRoleV1('detailsTab')).toBe(false);
    expect(surfaceRegistry.isPluginUiAuthoredViewInlineSurfaceRoleV1('appPage')).toBe(false);
    expect(PluginUiViewV2Schema.safeParse({
      id: 'activity',
      container: 'sessionInfoSection',
      target: { kind: 'session' },
      renderer: 'review-native',
    }).success).toBe(false);
  });

  it('derives the role/presentation mount union from the same rows', () => {
    const mounts: surfaceRegistry.PluginUiInlineSurfaceMountV1[] = [
      { role: 'widget', presentation: 'content' },
      { role: 'widget', presentation: 'fill' },
      { role: 'sessionSubagentLaunch', presentation: 'content' },
      { role: 'sessionSubagentDetails', presentation: 'fill' },
      { role: 'sessionInfoSection', presentation: 'content' },
    ];
    // @ts-expect-error `sessionSubagentLaunch` declares only `content`.
    const rejected: surfaceRegistry.PluginUiInlineSurfaceMountV1 = {
      role: 'sessionSubagentLaunch',
      presentation: 'fill',
    };
    expect(rejected.role).toBe('sessionSubagentLaunch');
    expect(mounts.every((mount) => surfaceRegistry.resolvePluginUiInlineSurfaceSlotV1(
      mount.role,
      mount.presentation,
    ) !== null)).toBe(true);
  });
});

it('admits a normal App Details tab on web and native phones', () => {
  const binding = normalizePluginUiDestinationBindingV1({
    pluginId: 'acme.review', destinationId: 'discussion-task-details', rendererId: 'native',
    container: 'detailsTab', target: { kind: 'app' }, instancePolicy: 'multiple',
  });
  expect(binding).toMatchObject({ container: 'detailsTab', targetKind: 'app', instancePolicy: 'multiple' });
  if (!binding) throw new Error('Missing App Details binding');
  for (const platform of ['web', 'ios', 'android'] as const) {
    expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({
      binding, platform, formFactor: 'phone',
    })).toBe(true);
  }
});

it('opens an App Details file viewer only with its file', () => {
  const binding = normalizePluginUiDestinationBindingV1({
    pluginId: 'acme.review', destinationId: 'file-viewer', rendererId: 'native',
    container: 'detailsTab', target: { kind: 'app' }, instancePolicy: 'singleton',
  });
  if (!binding) throw new Error('Missing App file viewer binding');
  const mounted = { binding, platform: 'web', formFactor: 'tablet' } as const;
  expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1(mounted)).toBe(false);
  expect(surfaceRegistry.isPluginUiDestinationBindingAdmittedAtRuntimeV1({ ...mounted, hostPurpose: 'openableContentViewer' })).toBe(true);
});
