import * as React from 'react';

import {
  useAppShellPluginUiProjection,
  useAppShellPluginUiProjectionReader,
} from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useOptionalCurrentUiContextReader } from '@/components/appShell/currentUiContext/CurrentUiContextProvider';
import {
  resolvePluginMediaSources,
  type PluginMediaSource,
  type PluginMediaSourceHostContext,
} from '@/components/plugins/mediaSources/resolvePluginMediaSources';
import { usePluginMediaSourceReadiness } from '@/components/plugins/mediaSources/usePluginMediaSourceReadiness';

/**
 * The AppShell's plugin dispatch context for media sources, built the way Universal Search builds it for
 * search providers: the committed projection reader, the shell's scope facts and its Account lifetime.
 * `mediaSourcesById` is the only projection fact this subscribes to, so a GIF source that appears or
 * leaves (plugin removed) re-resolves; other plugin churn does not render here. Readiness the map does not carry
 * (the Home's content services bit, the provider's configured key) comes from its owner, which hands out a new
 * context when it changes, so the picker and posted GIFs re-resolve then too.
 */
export function useExpressionMediaSourceContext(enabled = true): Readonly<{
  context: PluginMediaSourceHostContext;
  mediaSourcesRevision: unknown;
}> {
  const readShell = useAppShellPluginUiProjectionReader();
  const facts = useAppShellPluginUiProjection((value) => ({
    serverId: value.serverId,
    interactionEnabled: value.interactionEnabled,
    accountLifetime: value.accountLifetime,
    mediaSourcesById: enabled ? value.pluginUiProjection?.mediaSourcesById : undefined,
  }), enabled);
  const currentUiContext = useOptionalCurrentUiContextReader();
  const {
    serverId,
    interactionEnabled,
    accountLifetime,
    mediaSourcesById,
  } = facts;
  const readCurrentUiContext = currentUiContext?.readCurrentUiContext;
  const shellContext = React.useMemo<PluginMediaSourceHostContext>(
    () => ({
      readProjection: () => readShell().pluginUiProjection,
      scopedLaunchFacts: {
        serverId,
        // Ambient Machine selection is a dispatch fallback for legacy bindings.
        // It does not change the availability of the mounted media source.
        get machineId() { return readShell().machineId; },
        interactionEnabled,
      },
      accountLifetime,
      scopeIsCurrent: accountLifetime
        ? () => accountLifetime.isCurrent()
        : null,
      ...(readCurrentUiContext ? { readCurrentUiContext } : {}),
    }),
    [
      accountLifetime,
      interactionEnabled,
      readCurrentUiContext,
      readShell,
      serverId,
    ],
  );
  const context = usePluginMediaSourceReadiness(shellContext, mediaSourcesById);
  return { context, mediaSourcesRevision: mediaSourcesById };
}

/** The first GIF source the owner admits, or null: then the picker has no GIFs tab at all. */
export function useExpressionGifSource(enabled = true): Readonly<{
  source: PluginMediaSource | null;
  context: PluginMediaSourceHostContext;
}> {
  const { context, mediaSourcesRevision } = useExpressionMediaSourceContext(enabled);
  const source = React.useMemo(
    () => enabled ? resolvePluginMediaSources({ ...context, kind: 'gif' })[0] ?? null : null,
    // The revision is the projection fact the resolution reads; the context carries the dispatch scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [context, enabled, mediaSourcesRevision],
  );
  return { source, context };
}
