import * as React from 'react';
import { Platform } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { PluginError } from '@happier-dev/plugin-sdk';
import type { HostDatabaseWorkbench } from '@happier-dev/plugin-ui/hostApi';
import type { PluginUiEphemeralSharedScope } from '@happier-dev/plugin-ui';
import type {
  PluginUiHostApi,
  RenderContext,
  ResourceContent,
  SurfaceContext,
} from '@happier-dev/plugin-sdk/ui';
import type {
  PluginUiActionControlController,
} from '@happier-dev/plugin-sdk/ui';
import { PLUGIN_UI_HOST_API_VERSION_V1, type PluginUiActionControlPresentationV1 } from '@happier-dev/protocol/plugins/ui';

import { BUNDLED_PLUGIN_UI_APP_ARTIFACTS } from '@/sync/domains/plugins/availability/generatedBundledPluginUiArtifacts';
import { readBundledPluginUiAppArtifactAssetBytes } from '@/sync/domains/plugins/availability/bundledPluginUiArtifactAssetReader';
import { materializeVerifiedPluginArtifactSource } from '@/sync/domains/plugins/availability/artifactLease';
import { createBundledPluginUiAppExactArtifactSourceFromInventory } from '@/sync/domains/plugins/availability/bundledAppExactArtifactSource';
import { createPluginReactNativeBundleCache, type PluginReactNativeBundleCacheIdentity } from '@/components/plugins/reactNative/bundleCache';
import { loadPluginReactNativeBundleModule } from '@/components/plugins/reactNative/loader';
import type { PluginReactNativeSurfaceModule } from '@/components/plugins/reactNative/PluginReactNativeSurface';
import { createMountedPluginUiPresentationHost } from '@/components/plugins/surfaces/mountedPluginUiPresentationHost';
import {
  recordPluginActionControlPlacement,
  type PluginSurfaceActionControls,
} from '@/components/plugins/surfaces/pluginSurfaceActionControls';
import {
  projectPluginUiHostPalette,
  readPluginUiHostTypography,
} from '@/components/plugins/surfaces/pluginUiThemeProjection';

/**
 * Dev-only: mounts one bundled plugin artifact (the bytes Home would run) with a fixture Host API, so a
 * `/dev` specimen shows a plugin surface's real rendering without a Machine. Every unanswered method throws.
 */

export type BundledPluginFixtureAnswers = Readonly<{
  /** The fixture's answer per Action local id or host Action id. */
  executeAction?: (actionId: string, input: unknown) => Promise<unknown>;
  readResource?: (localId: string) => Promise<ResourceContent>;
}>;

export function createBundledPluginFixtureHostApi(
  context: SurfaceContext,
  answers: BundledPluginFixtureAnswers,
  label: string,
): PluginUiHostApi {
  const unsupported = async (): Promise<never> => {
    throw new Error(`The ${label} fixture does not support this.`);
  };
  return {
    version: () => ({
      apiVersion: PLUGIN_UI_HOST_API_VERSION_V1,
      wireVersion: 1,
      methods: [
        'context',
        'readResource',
        'executeAction',
        'admitAction',
        'openSurface',
        'openExternalLink',
      ],
    }),
    context: async () => context,
    widgetArea: unsupported,
    actionControl: unsupported,
    downloadFile: unsupported,
    watchContext: async () => ({ dispose() {} }),
    executeAction: (async (action: unknown, input?: unknown) => {
      if (!answers.executeAction) return await unsupported();
      const actionId = typeof action === 'string' ? action : (action as { localId: string }).localId;
      return await answers.executeAction(actionId, input);
    }) as PluginUiHostApi['executeAction'],
    selectActionInput: unsupported,
    admitAction: async () => true,
    readEntityDragItem: unsupported,
    updateEntityDragDrop: unsupported,
    watchEntityDragDrop: unsupported,
    openNewSession: unsupported,
    openSideChat: unsupported,
    openManagedMachineConfiguration: unsupported,
    openDeployment: unsupported,
    openAutomationEvent: unsupported,
    revealSessionInput: unsupported,
    pickWorkspaceFile: unsupported,
    openConnectedAccounts: unsupported,
    settleEphemeralInput: unsupported,
    readResource: (async (resource: unknown) => {
      if (!answers.readResource) return await unsupported();
      return await answers.readResource(
        typeof resource === 'string'
          ? resource
          : (resource as { localId: string }).localId,
      );
    }) as PluginUiHostApi['readResource'],
    statOpenableContent: async () => ({ status: 'unsupported' as const }),
    watchOpenableContent: async () => ({ dispose: () => undefined }),
    readOpenableContent: async () => ({ status: 'unsupported' as const }),
    readStoredImage: unsupported,
    watchLiveStream: unsupported,
    watchPresence: unsupported,
    watchResource: async () => {
      throw new PluginError({ code: 'unsupported_method' });
    },
    activeComposer: unsupported,
    readComposer: unsupported,
    readDiscussionComposer: unsupported,
    watchComposer: unsupported,
    applyComposer: unsupported,
    focusComposer: unsupported,
    setComposerDecorations: unsupported,
    acquireComposerInputLock: unsupported,
    pickComposerMedia: unsupported,
    inspectComposerContent: unsupported,
    releaseComposerContent: unsupported,
    readSession: async () => null,
    readMachineDisplayName: async () => ({ status: 'unavailable' }),
    watchSession: unsupported,
    respondToSessionPermission: async () => ({
      status: 'refused',
      reason: 'sessionUnavailable',
    }),
    publishCurrentUiContext: () => undefined,
    openSurface: async () => undefined,
    openResource: unsupported,
    replacePageLocation: unsupported,
    setPageNavigation: unsupported,
    setUnsavedChanges: unsupported,
    deviceState: unsupported,
    notify: async () => undefined,
    confirm: async () => false,
    diagnostic: () => undefined,
    readClipboard: async () => '',
    writeClipboard: async () => undefined,
    openExternalLink: async () => undefined,
  } satisfies PluginUiHostApi;
}

type SpecimenControl = {
  action: string;
  presentation: PluginUiActionControlPresentationV1;
  controller: PluginUiActionControlController;
  busy: boolean;
};
type SpecimenControlExecution = Parameters<PluginUiActionControlController['onSettled']>[0];

/**
 * The host's Action controls, drawn by the host's own inline button (`PluginInlineActionControl`): a press asks the
 * author's controller to prepare, answers from the fixture as the Action executor would (or with the fixture's own
 * refusal), and settles back, so a specimen's controls show their real results. No other host machinery is stood in
 * for. Pass `controls` as the presentation's `actionControls` and `actionControl` as the Host API method.
 */
export function createSpecimenActionControls(
  execute: (actionId: string, input: unknown) => Promise<unknown>,
  refuse?: (actionId: string, input: unknown) => SpecimenControlExecution | null,
) {
  const bound = new Map<string, SpecimenControl>();
  const listeners = new Set<() => void>();
  let snapshot: ReturnType<PluginSurfaceActionControls['getSnapshot']> = Object.freeze([]);
  const publish = () => {
    snapshot = Object.freeze([...bound].map(([id, control]) => Object.freeze({ id, presentation: control.presentation, busy: control.busy })));
    for (const listener of listeners) listener();
  };
  let next = 0;
  const controls = {
    getSnapshot: () => snapshot,
    getSlotSnapshot: () => Object.freeze([]),
    placeInline: () => () => {},
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    async press(id: string) {
      const control = bound.get(id);
      if (!control) return;
      const preparation = await control.controller.prepare({ signal: new AbortController().signal });
      if (!preparation) return;
      control.busy = true;
      publish();
      const execution = refuse?.(control.action, preparation.input)
        ?? { ok: true, result: await execute(control.action, preparation.input) } as SpecimenControlExecution;
      control.busy = false;
      publish();
      control.controller.onSettled(execution);
    },
    commit: async () => undefined,
    invalidatePreparations() {},
    handleRequest: (() => undefined) as unknown as PluginSurfaceActionControls['handleRequest'],
    dispose() {},
  } satisfies PluginSurfaceActionControls;
  const actionControl = (async (
    request: Readonly<{ action: unknown; presentation: PluginUiActionControlPresentationV1 }>,
    controller: PluginUiActionControlController,
  ) => {
    const id = `specimen-control-${next++}`;
    bound.set(id, { action: typeof request.action === 'string' ? request.action : JSON.stringify(request.action), presentation: request.presentation, controller, busy: false });
    publish();
    const control = {
      update: async (presentation: PluginUiActionControlPresentationV1) => {
        const held = bound.get(id);
        if (held) { held.presentation = presentation; publish(); }
      },
      dispose: () => { bound.delete(id); publish(); },
    };
    recordPluginActionControlPlacement(control, id);
    return control;
  }) as unknown as PluginUiHostApi['actionControl'];
  return { controls, actionControl };
}

/** The bundled artifact's `renderSurface`, evaluated once from the app's own artifact inventory. */
export function useBundledPluginSurfaceModule(
  pluginId: string,
  artifactId: string,
): PluginReactNativeSurfaceModule | null {
  const artifact = BUNDLED_PLUGIN_UI_APP_ARTIFACTS.find(
    (entry) =>
      entry.pluginId === pluginId &&
      entry.artifactId === artifactId &&
      entry.tier === 'reactNative',
  );
  const [loaded, setLoaded] = React.useState<Readonly<{
    artifact: typeof artifact;
    module: PluginReactNativeSurfaceModule;
  }> | null>(null);
  React.useEffect(() => {
    let active = true;
    const graph = artifact?.artifactGraph;
    if (!artifact || !graph) return;
    void (async () => {
      const platform = Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web';
      const identity = { pluginId: artifact.pluginId, artifactId: artifact.artifactId,
        contributionId: artifact.artifactId, artifactDigest: artifact.digest, platform } satisfies PluginReactNativeBundleCacheIdentity;
      const source = createBundledPluginUiAppExactArtifactSourceFromInventory({ inventory: [artifact],
        readBundledAssetBytes: readBundledPluginUiAppArtifactAssetBytes });
      const verified = await materializeVerifiedPluginArtifactSource({
        artifact: { ...identity, digest: artifact.digest, tier: 'reactNative', releaseVersion: artifact.releaseVersion,
          hostUiApiRange: graph.hostUiApiRange },
        graph, sources: [source], isCurrent: () => active,
      });
      if (verified.kind !== 'available' || !active) return;
      const files = verified.files.map(({ file, bytes }) => ({ ...file, bytes }));
      const entry = files.find(file => file.relativePath === graph.entry);
      if (!entry) return;
      const cache = createPluginReactNativeBundleCache();
      cache.putInstalledArtifact({ identity, bytes: entry.bytes, format: 'plainJs', entryRelativePath: graph.entry, files });
      const result = await loadPluginReactNativeBundleModule({ cache, identity, hostPlatform: platform });
      if (active && result.ok) setLoaded({ artifact, module: result.module });
    })().catch(() => {
      if (active) setLoaded(null);
    });
    return () => {
      active = false;
    };
  }, [artifact]);
  return loaded?.artifact === artifact ? (loaded?.module ?? null) : null;
}

/** One fixture mount: the module's element with the host's presentation (palette, type, header binding). */
export function BundledPluginSurfaceMount(
  props: Readonly<{
    module: PluginReactNativeSurfaceModule | null;
    pluginId: string;
    displayName: string;
    context: SurfaceContext;
    hostApi: PluginUiHostApi;
    ephemeralSharedScope?: PluginUiEphemeralSharedScope;
    widgetPresentation?: RenderContext['widgetPresentation'];
    launchInput?: RenderContext['launchInput'];
    /** The page location a page surface opens at, as the host's page route would deliver it. */
    subPath?: string;
    presentation?: Omit<
      Parameters<typeof createMountedPluginUiPresentationHost>[1],
      'palette' | 'typography'
    >;
    /** Workbench facts the live App reads from its Machines, for a state no Machine here is in. */
    databaseWorkbench?: Partial<HostDatabaseWorkbench>;
  }>,
): React.ReactElement | null {
  const { theme } = useUnistyles();
  const presentationHost = React.useMemo(
    () => {
      const host = createMountedPluginUiPresentationHost(
        { displayName: props.displayName },
        {
          palette: projectPluginUiHostPalette(theme),
          typography: readPluginUiHostTypography(theme),
          ...props.presentation,
        },
      );
      return props.databaseWorkbench && host.databaseWorkbench
        ? { ...host, databaseWorkbench: { ...host.databaseWorkbench, ...props.databaseWorkbench } } : host;
    },
    [props.databaseWorkbench, props.displayName, props.presentation, theme],
  );
  return React.useMemo(() => {
    if (!props.module) return null;
    const renderContext = Object.freeze({
      plugin: Object.freeze({ id: props.pluginId, version: '0.0.0' }),
      surface: props.context,
      hostApi: props.hostApi,
      activity: Object.freeze({ active: true }),
      signal: new AbortController().signal,
      ...(props.widgetPresentation === undefined ? {} : { widgetPresentation: props.widgetPresentation }),
      ...(props.launchInput === undefined
        ? {}
        : { launchInput: props.launchInput }),
      ...(props.subPath === undefined ? {} : { subPath: props.subPath }),
    }) satisfies RenderContext;
    const entry = props.module.renderSurface(renderContext);
    return entry
      ? React.cloneElement(
          entry as React.ReactElement<Record<string, unknown>>,
          {
            presentationHost,
            ...(props.ephemeralSharedScope ? { ephemeralSharedScope: props.ephemeralSharedScope } : {}),
          },
        )
      : null;
  }, [
    presentationHost,
    props.context,
    props.ephemeralSharedScope,
    props.hostApi,
    props.launchInput,
    props.module,
    props.pluginId,
    props.subPath,
    props.widgetPresentation,
  ]);
}
