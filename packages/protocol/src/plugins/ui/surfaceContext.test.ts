import { describe, expect, it } from 'vitest';

import {
  PluginUiHostApiSurfaceContextV1Schema,
  PluginUiHostApiSurfaceTargetV1Schema,
  PluginUiMountContextV1Schema,
  PluginUiSurfaceContextV1Schema,
  PluginUiSurfacePlacementV1Schema,
} from './surfaceContext.js';
import { PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1 } from '../contributions/ui/surfaceRegistry.js';

describe('plugin UI surface context', () => {
  it('discloses exact Machine identity through a closed target distinct from Services panels', () => {
    const target = { kind: 'machine', serverId: 'home-a', machineId: 'machine-a', homeId: 'home-identity-a', installationId: 'installation-a' };
    expect(PluginUiHostApiSurfaceTargetV1Schema.parse(target)).toEqual(target);
    expect(PluginUiHostApiSurfaceTargetV1Schema.parse({ kind: 'machine', serverId: 'home-a', machineId: 'machine-a' }))
      .toEqual({ kind: 'machine', serverId: 'home-a', machineId: 'machine-a' });
    for (const candidate of [
      { kind: 'machine' }, { kind: 'machine', serverId: 'home-a' },
      { kind: 'machine', machineId: 'machine-a' },
      { ...target, serverId: ' ' }, { ...target, machineId: '' },
      { ...target, homeId: '' }, { ...target, installationId: ' ' },
      { ...target, sessionId: 'session-a' }, { ...target, permission: 'manage' },
    ]) {
      expect(PluginUiHostApiSurfaceTargetV1Schema.safeParse(candidate).success).toBe(false);
    }
    expect(PluginUiHostApiSurfaceTargetV1Schema.safeParse({ kind: 'services' }).success).toBe(true);
    expect(PluginUiHostApiSurfaceTargetV1Schema.safeParse({ ...target, kind: 'services' }).success).toBe(false);
    expect(PluginUiSurfacePlacementV1Schema.safeParse('machineSurface').success).toBe(true);
  });

  it('discloses canonical Project identity and accepted context through a closed target', () => {
    const target = { kind: 'project', projectKey: 'logical-project',
      repository: { kind: 'github', deployment: 'https://github.com', repository: 'acme/repo' },
      source: { serverId: 'home', source: { id: 'source', revision: 1, name: 'Repo', audience: [], createdByAccountId: 'owner', owner: { kind: 'account', accountId: 'owner' },
        repository: { provider: { id: 'happier.scm.forge.github/github', kind: 'github', displayName: 'GitHub', baseUrl: 'https://github.com' },
          repository: { nameWithOwner: 'acme/repo', cloneUrl: 'https://github.com/acme/repo.git', visibility: 'private' }, protocol: 'https' } } },
      checkout: { id: 'checkout', serverId: 'home', machineId: 'offline', rootPath: '/repo', createdAtMs: 1 } };
    expect(PluginUiHostApiSurfaceTargetV1Schema.parse(target)).toMatchObject(target);
    expect(PluginUiHostApiSurfaceTargetV1Schema.parse({ kind: 'project', projectKey: 'logical-project' }))
      .toEqual({ kind: 'project', projectKey: 'logical-project' });
    for (const candidate of [{ kind: 'project', projectId: 'checkout' }, { ...target, projectId: 'checkout' },
      { ...target, source: { serverId: 'home', source: {} } },
      { ...target, source: { ...target.source, credentials: 'secret' } },
      { ...target, repository: { ...target.repository, credentials: 'secret' } },
      { ...target, checkout: { ...target.checkout, futureAuthority: true } }]) {
      expect(PluginUiHostApiSurfaceTargetV1Schema.safeParse(candidate).success).toBe(false);
    }
  });
  it('owns the complete strict author-facing Host API context separately from the private request key', () => {
    const surface = {
      mount: {
        kind: 'destination',
        destination: { pluginId: 'acme.preview', localId: 'details' },
        container: 'detailsPane',
      },
      target: { kind: 'session', sessionId: 'session-1', agentId: 'codex' },
      accountEncryptionMode: 'e2ee',
      platform: 'web',
      locale: 'en-GB',
      direction: 'ltr',
      colorScheme: 'dark',
      contrast: 'normal',
      textScale: 1,
      reducedMotion: false,
      screenReaderEnabled: false,
      safeAreaInsets: { top: 0, right: 0, bottom: 0, left: 0 },
      theme: {
        version: 1,
        colors: {
          canvas: '#101010', surface: '#202020', elevatedSurface: '#303030', text: '#f0f0f0',
          secondaryText: '#c0c0c0', mutedText: '#909090', border: '#404040', divider: '#353535',
          focus: '#5599ff', accent: '#2277ee', onAccent: '#ffffff', success: '#34c759',
          warning: '#ff9500', attention: '#945200', danger: '#ff3b30', info: '#5856d6', control: '#252525',
          controlDisabled: '#454545', overlay: 'rgba(0, 0, 0, 0.5)',
        },
        spacing: { xsmall: 4, small: 8, medium: 12, large: 16, xlarge: 20 },
        radii: { small: 4, control: 8, panel: 12, pill: 999 },
        typography: {
          body: { fontSize: 13, lineHeight: 17, fontWeight: '400' },
          reading: { fontSize: 14, lineHeight: 21, fontWeight: '400' },
          label: { fontSize: 11, lineHeight: 14, fontWeight: '500' },
          title: { fontSize: 15, lineHeight: 20, fontWeight: '500' },
          caption: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
          code: { fontSize: 12, lineHeight: 16, fontFamily: 'IBMPlexMono-Regular' },
        },
      },
      translations: { 'plugin.title': 'Preview' },
      targetedContributions: {
        target: {
          pluginId: 'acme.preview',
          occurrenceId: 'target-occurrence-a',
          sourceCustody: { kind: 'development', registeredRootId: 'preview-root' },
        },
        points: [],
      },
    } as const;

    expect(PluginUiSurfaceContextV1Schema.safeParse(surface).success).toBe(false);
    expect(PluginUiHostApiSurfaceContextV1Schema.parse(surface)).toEqual(surface);
    const reviewOpener = { pageKind: { pluginId: 'acme.preview', localId: 'details' }, subPath: null,
      review: { kind: 'page', reviewId: 'review-1' } } as const;
    expect(PluginUiHostApiSurfaceContextV1Schema.parse({ ...surface, openedFrom: reviewOpener }).openedFrom)
      .toEqual(reviewOpener);
    const withTypeface = { ...surface, theme: { ...surface.theme, typography: {
      ...surface.theme.typography,
      body: { ...surface.theme.typography.body, fontFamily: 'IBMPlexMono-Regular' },
      title: { ...surface.theme.typography.title, fontFamily: 'IBMPlexMono-SemiBold' },
    } } };
    expect(PluginUiHostApiSurfaceContextV1Schema.parse(withTypeface).theme.typography).toEqual(withTypeface.theme.typography);
    expect(PluginUiHostApiSurfaceContextV1Schema.parse({ ...surface, mountId: 'physical-renderer-instance' }))
      .toHaveProperty('mountId', 'physical-renderer-instance');
    expect(PluginUiHostApiSurfaceContextV1Schema.parse(surface)).not.toHaveProperty('mountId');
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({ ...surface, mountId: '   ' }).success).toBe(false);
    const accountScope = { serverId: 'home-a', accountId: 'viewer-a' };
    expect(PluginUiHostApiSurfaceContextV1Schema.parse({ ...surface, accountScope }).accountScope).toEqual(accountScope);
    for (const invalid of [{ serverId: '', accountId: 'viewer-a' }, { serverId: 'home-a' }, { ...accountScope, grant: 'writer' }]) {
      expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({ ...surface, accountScope: invalid }).success).toBe(false);
    }
    const spinner = { style: 'hWave', speed: 'slow', pause: 'long' };
    const withSpinner = { ...surface, theme: { ...surface.theme, spinner } };
    expect(PluginUiHostApiSurfaceContextV1Schema.parse(withSpinner).theme.spinner).toEqual(spinner);
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({ ...withSpinner, theme: {
      ...withSpinner.theme, spinner: { ...spinner, pause: 500 },
    } }).success).toBe(false);
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({ ...withSpinner, theme: {
      ...withSpinner.theme, spinner: { ...spinner, unexpected: true },
    } }).success).toBe(false);
    const gradient = { colors: ['rgba(0,0,0,0)', 'rgba(0,0,0,0.024)'], locations: [0.3, 1], start: { x: 0.5, y: 0 }, end: { x: 0.5, y: 1 } };
    const withFinish = { ...surface, theme: { ...surface.theme, surfaceFinish: { card: { ...gradient, futurePaintHint: true }, composer: null, futureRole: gradient } } };
    expect(PluginUiHostApiSurfaceContextV1Schema.parse(withFinish).theme.surfaceFinish).toEqual({ card: gradient, composer: null });
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({ ...withFinish, theme: { ...withFinish.theme, surfaceFinish: { card: { colors: ['one-stop'] } } } }).success).toBe(false);
    const withStatusText = { ...surface, theme: { ...surface.theme, statusText: {
      success: '#187733', warning: '#9a5c00', attention: '#945200', danger: '#c62828', info: '#4e5ba5', neutral: '#6c6c70',
    } } };
    expect(PluginUiHostApiSurfaceContextV1Schema.parse(withStatusText)).toEqual(withStatusText);
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({ ...withStatusText, theme: {
      ...withStatusText.theme, statusText: { ...withStatusText.theme.statusText, extra: '#ffffff' },
    } }).success).toBe(false);
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({
      ...surface,
      unexpected: true,
    }).success).toBe(false);
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({
      ...surface,
      target: { kind: 'browser', targetId: 'browser-1', origin: 'https://happier.dev', extra: true },
    }).success).toBe(false);
    const appPage = {
      ...surface,
      mount: {
        kind: 'destination',
        destination: { pluginId: 'acme.preview', localId: 'inbox' },
        container: 'appPage',
      },
      target: { kind: 'app' },
      page: { columnVisible: true },
    } as const;
    expect(PluginUiHostApiSurfaceContextV1Schema.parse(appPage)).toEqual(appPage);
    // Account-visible static artifacts have no executable daemon occurrence.
    // Their context must not fabricate a target snapshot to negotiate the ABI.
    const { targetedContributions: _runtimeTarget, ...staticAppPage } = appPage;
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse(staticAppPage).success).toBe(true);
    expect(PluginUiHostApiSurfaceContextV1Schema.parse({ ...appPage, page: { columnVisible: false } }).page).toEqual({ columnVisible: false });
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({ ...appPage, page: { columnVisible: true, extra: true } }).success).toBe(false);
    // A companion opened from a page item reads its opener's launch input and current location; nothing else rides along.
    const openedFrom = { pageKind: { pluginId: 'happier.triage', localId: 'triage' }, launchInput: { lens: 'mine' }, subPath: 'e,issue,56' };
    expect(PluginUiHostApiSurfaceContextV1Schema.parse({ ...appPage, openedFrom }).openedFrom).toEqual(openedFrom);
    expect(PluginUiHostApiSurfaceContextV1Schema.parse({ ...appPage, openedFrom: { ...openedFrom, subPath: null } }).openedFrom?.subPath).toBeNull();
    expect(PluginUiHostApiSurfaceContextV1Schema.safeParse({ ...appPage, openedFrom: { ...openedFrom, sessionId: 's-1' } }).success).toBe(false);
  });

  it('models one closed public destination-or-embedded mount context', () => {
    expect(PluginUiMountContextV1Schema.parse({
      kind: 'destination',
      destination: { pluginId: 'acme.preview', localId: 'details' },
      container: 'detailsPane',
    })).toEqual({
      kind: 'destination',
      destination: { pluginId: 'acme.preview', localId: 'details' },
      container: 'detailsPane',
    });
    expect(PluginUiMountContextV1Schema.parse({
      kind: 'embedded',
      role: 'detail',
      presentation: 'content',
    })).toEqual({
      kind: 'embedded',
      role: 'detail',
      presentation: 'content',
    });
    expect(PluginUiMountContextV1Schema.safeParse({
      kind: 'destination',
      destination: { pluginId: 'acme.preview', localId: 'details' },
      container: 'detailsPane',
      role: 'detail',
    }).success).toBe(false);
    expect(PluginUiMountContextV1Schema.safeParse({
      kind: 'embedded',
      role: 'detail',
      presentation: 'content',
      destination: { pluginId: 'acme.preview', localId: 'invented' },
    }).success).toBe(false);
  });

  it('carries demanded Review identity and opaque namespaced finding data in the existing mount', () => {
    const review = { kind: 'finding', reviewId: 'review-42', commentId: 'comment-3',
      namespace: 'happier.review.coderabbit', extension: { category: 'security', confidence: 0.9 } };
    const mount = { kind: 'embedded', role: 'reviewFinding', presentation: 'content', review };
    expect(PluginUiMountContextV1Schema.parse(mount)).toEqual(mount);
    expect(PluginUiMountContextV1Schema.safeParse({ ...mount, review: { ...review, permission: 'edit' } }).success).toBe(false);
    expect(PluginUiMountContextV1Schema.safeParse({ ...mount, review: { ...review, commentId: '' } }).success).toBe(false);
    const page = { kind: 'destination', destination: { pluginId: 'happier.review.coderabbit', localId: 'review' },
      container: 'appPage', review: { kind: 'page', reviewId: 'review-42' } };
    expect(PluginUiMountContextV1Schema.parse(page)).toEqual(page);
  });

  it('models concrete placement contexts for every generic plugin surface family', () => {
    expect(PluginUiSurfacePlacementV1Schema.options).toEqual([
      'structuredMessage',
      'sessionPane',
      'sessionHeaderAction',
      'projectSurface',
      'machineSurface',
      'deploymentEnvironmentSurface',
      'appSurface',
      'browserSurface',
      'rightSidebarSurface',
      'servicesSurface',
      'composerSurface',
      'ephemeralSurface',
      'unknown',
    ]);

    for (const placement of [
      'projectSurface',
      'machineSurface',
      'deploymentEnvironmentSurface',
      'appSurface',
      'browserSurface',
      'rightSidebarSurface',
      'servicesSurface',
      'sessionPane',
      'composerSurface',
      'ephemeralSurface',
    ] as const) {
      expect(PluginUiSurfaceContextV1Schema.parse({
        pluginId: 'acme.preview',
        contributionId: 'panel',
        surfaceId: `surface:${placement}`,
        placement,
        platform: 'web',
        channel: 'internal',
      }).placement).toBe(placement);
    }
  });

  it('keeps direct destination contexts registry-derived and semantic contexts outside mounted slots', () => {
    const destinationPlacements = new Set(
      PLUGIN_UI_DESTINATION_BINDING_SLOTS_V1.map((slot) => slot.surfaceContextPlacement),
    );

    expect(destinationPlacements).toEqual(new Set([
      'sessionPane',
      'projectSurface',
      'machineSurface',
      'deploymentEnvironmentSurface',
      'appSurface',
      'browserSurface',
      'rightSidebarSurface',
      'servicesSurface',
    ]));
    expect(destinationPlacements.has('structuredMessage')).toBe(false);
    expect(destinationPlacements.has('sessionHeaderAction')).toBe(false);
    expect(destinationPlacements.has('unknown')).toBe(false);
  });
});
