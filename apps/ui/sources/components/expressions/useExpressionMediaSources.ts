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
import { useFeatureEnabled } from '@/hooks/server/useFeatureEnabled';
import { readPluginAccountAvailability, usePluginAccountUiProjectionInputs } from '@/sync/domains/plugins/availability/projection';
import { areServerAccountScopesEqual, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

/**
 * The AppShell's plugin dispatch context for media sources, built the way Universal Search builds it for
 * search providers: the committed projection reader, the shell's scope facts and its Account lifetime.
 * `mediaSourcesById` is the only projection fact this subscribes to, so a GIF source that appears or
 * leaves (plugin removed) re-resolves; other plugin churn does not render here. Readiness the map does not carry
 * (the Home's content services bit, the provider's configured key) comes from its owner, which hands out a new
 * context when it changes, so the picker and posted GIFs re-resolve then too. Readers bound to
 * another Home use its addressed Account catalog; the shell's Machine and UI context stay local.
 */
export function useExpressionMediaSourceContext(
  enabled = true,
  readerLifetime?: ServerAccountScopeLifetime | null,
): Readonly<{
  context: PluginMediaSourceHostContext;
  mediaSourcesRevision: unknown;
}> {
  const readShell = useAppShellPluginUiProjectionReader();
  const readerScope = readerLifetime?.isCurrent() ? readerLifetime.scope : null;
  const ambient = readerLifetime === undefined;
  const shell = useAppShellPluginUiProjection((value) =>
    ambient || areServerAccountScopesEqual(readerScope, value.accountLifetime?.scope) ? {
      serverId: value.serverId,
      interactionEnabled: value.interactionEnabled,
      accountLifetime: value.accountLifetime,
      mediaSourcesById: enabled ? value.pluginUiProjection?.mediaSourcesById : undefined,
    } : null,
  enabled && (ambient || readerScope !== null));
  const addressedScope = enabled && shell === null ? readerScope : null;
  const hostBundledUiEnabled = useFeatureEnabled(addressedScope ? 'plugins.ui.reactNativeBundles' : null,
    { scopeKind: 'spawn', serverId: addressedScope?.serverId ?? null });
  const addressedProjection = usePluginAccountUiProjectionInputs(
    enabled && hostBundledUiEnabled ? addressedScope : null, { addressedCensus: true },
  )?.accountUiProjection;
  const mediaSourcesById = shell?.mediaSourcesById ?? addressedProjection?.mediaSourcesById;
  const currentUiContext = useOptionalCurrentUiContextReader();
  const serverId = ambient ? shell?.serverId ?? null : readerScope?.serverId ?? null;
  const interactionEnabled = shell?.interactionEnabled ?? false;
  const accountLifetime = ambient ? shell?.accountLifetime ?? null : readerLifetime;
  const readCurrentUiContext = ambient ? currentUiContext?.readCurrentUiContext : undefined;
  const mediaContext = React.useMemo<PluginMediaSourceHostContext>(
    () => {
      const readMatchingShell = () => {
        const current = readShell();
        return ambient || (
          current.accountLifetime?.isCurrent() && areServerAccountScopesEqual(readerScope, current.accountLifetime.scope)
        ) ? current : null;
      };
      return {
        readProjection: () => {
          if (!enabled) return null;
          if (ambient) return readShell().pluginUiProjection;
          if (!readerScope || !accountLifetime?.isCurrent()) return null;
          const current = readMatchingShell();
          if (current) return current.pluginUiProjection;
          return hostBundledUiEnabled ? readPluginAccountAvailability(readerScope).readAccountUiProjection() : null;
        },
        scopedLaunchFacts: {
          serverId,
          // Legacy Machine bindings can only borrow a Machine from the matching Account.
          get machineId() { return readMatchingShell()?.machineId ?? null; },
          interactionEnabled,
        },
        accountLifetime,
        scopeIsCurrent: accountLifetime
          ? () => accountLifetime.isCurrent()
          : null,
        ...(readCurrentUiContext ? { readCurrentUiContext } : {}),
      };
    },
    [
      accountLifetime,
      ambient,
      enabled,
      hostBundledUiEnabled,
      interactionEnabled,
      readCurrentUiContext,
      readShell,
      readerScope,
      serverId,
    ],
  );
  const context = usePluginMediaSourceReadiness(mediaContext, mediaSourcesById);
  return { context, mediaSourcesRevision: mediaSourcesById };
}

/** The first GIF source the owner admits, or null: then the picker has no GIFs tab at all. */
export function useExpressionGifSource(enabled = true, readerLifetime?: ServerAccountScopeLifetime | null): Readonly<{
  source: PluginMediaSource | null;
  context: PluginMediaSourceHostContext;
}> {
  const { context, mediaSourcesRevision } = useExpressionMediaSourceContext(enabled, readerLifetime);
  const source = React.useMemo(
    () => enabled ? resolvePluginMediaSources({ ...context, kind: 'gif' })[0] ?? null : null,
    // The revision is the projection fact the resolution reads; the context carries the dispatch scope.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [context, enabled, mediaSourcesRevision],
  );
  return { source, context };
}
