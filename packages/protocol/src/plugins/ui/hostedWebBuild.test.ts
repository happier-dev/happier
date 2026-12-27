import { describe, expect, it } from 'vitest';

import {
  PluginHostedWebRuntimeModeV1Schema,
  buildPluginHostedWebStaticAssetPreviewId,
} from './hostedWebBuild.js';
import { PluginHostedWebContributionV1Schema } from '../contributions/ui/hostedWeb.js';

describe('hosted-web build and serving metadata', () => {
  it('models static assets and session endpoints without requiring managed local services', () => {
    expect(PluginHostedWebRuntimeModeV1Schema.parse({
      kind: 'installedStaticAssets',
      artifactId: 'artifact-preview-web',
      assetRootId: 'preview-web',
    })).toMatchObject({ kind: 'installedStaticAssets' });

    expect(PluginHostedWebRuntimeModeV1Schema.parse({
      kind: 'registeredSessionEndpoint',
      endpointIdPath: '/endpoints/preview/id',
    })).toMatchObject({ kind: 'registeredSessionEndpoint' });

    expect(PluginHostedWebRuntimeModeV1Schema.safeParse({
      kind: 'managedLocalService',
      localServiceId: 'retired-dev-server',
    }).success).toBe(false);

    const hostedWebContribution = {
      id: 'retired-managed-hosted-web',
      service: { kind: 'staticAssets', assetRootId: 'preview-web' },
      entry: { routeMode: 'pathFallback' },
      bridge: { allowedMessages: [] },
      display: { titleKey: 'plugin.preview.title' },
      sandbox: {},
      security: {},
      fallback: { kind: 'descriptor', descriptorId: 'fallback' },
    } as const;
    expect(PluginHostedWebContributionV1Schema.safeParse(hostedWebContribution).success).toBe(true);
    expect(PluginHostedWebContributionV1Schema.safeParse({
      ...hostedWebContribution,
      service: { kind: 'managedService', serviceId: 'retired-dev-server' },
    }).success).toBe(false);
  });

  it('builds session and machine scoped static asset preview ids', () => {
    const input = {
      pluginId: 'acme.docs',
      contributionId: 'panel-main',
      sessionId: 'session-1',
      machineId: 'machine-1',
    };
    expect(buildPluginHostedWebStaticAssetPreviewId(input)).toBe('plugin-static:acme.docs:panel-main:session-1:machine-1');
    expect(buildPluginHostedWebStaticAssetPreviewId({ ...input, contributionId: 'panel/main' }))
      .toBe('plugin-static:acme.docs:panel%2Fmain:session-1:machine-1');
    expect(buildPluginHostedWebStaticAssetPreviewId({ ...input, sessionId: 'session:1' }))
      .not.toBe(buildPluginHostedWebStaticAssetPreviewId({ ...input, sessionId: 'session', machineId: '1:machine-1' }));
  });

  it('fits long component identities into the preview wire budget without aliasing them', () => {
    const input = { pluginId: 'acme.docs', contributionId: 'a'.repeat(256), sessionId: 'session-1', machineId: 'machine-1' };
    const preview = buildPluginHostedWebStaticAssetPreviewId(input);
    expect(preview.length).toBeLessThanOrEqual(256);
    expect(preview).toBe(buildPluginHostedWebStaticAssetPreviewId({ ...input }));
    expect(preview).not.toBe(buildPluginHostedWebStaticAssetPreviewId({ ...input, contributionId: 'b' + input.contributionId.slice(1) }));
  });
});
