import * as React from 'react';
import { View } from 'react-native';
import type {
  WidgetInstanceV1,
  WidgetSurfaceRefV1,
} from '@happier-dev/protocol/widgets';

import { useAppShellPluginUiProjectionCurrentness } from '@/components/appShell/plugins/AppShellPluginUiProjection';
import { useScopedPluginUiProjection } from '@/components/plugins/projection/useScopedPluginUiProjection';
import {
  WidgetSurface,
  type WidgetSurfaceProps,
} from '@/components/widgets/surface/WidgetSurface';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';
import type {
  ServerAccountScope,
  ServerAccountScopeLifetime,
} from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScope } from '@/sync/domains/state/storage';

const EMPTY_CONTEXT = Object.freeze({});

/**
 * A saved widget, read: the widget itself, mounted by the one widget surface owner with the
 * viewer's own access (as it would read on their Home), never its stored definition as text.
 */
export function ArtifactWidgetBody(
  props: Readonly<{
    artifact: DecryptedArtifact;
    lifetime?: ServerAccountScopeLifetime;
  }>,
): React.ReactElement {
  return (
    <View testID="artifact:widget">
      {props.lifetime ? (
        <AddressedWidget artifact={props.artifact} lifetime={props.lifetime} />
      ) : (
        <ActiveWidget artifact={props.artifact} />
      )}
    </View>
  );
}

function ActiveWidget(props: Readonly<{ artifact: DecryptedArtifact }>) {
  const runtime = useAppShellPluginUiProjectionCurrentness();
  const scope = useActiveServerAccountScope();
  return scope ? (
    <SavedWidget artifact={props.artifact} scope={scope} appRuntime={runtime} />
  ) : null;
}

/** On another Home, its own plugins, Account and opened definition draw the widget. */
function AddressedWidget(
  props: Readonly<{
    artifact: DecryptedArtifact;
    lifetime: ServerAccountScopeLifetime;
  }>,
) {
  const { artifact, lifetime } = props;
  const runtime = useScopedPluginUiProjection({
    serverId: lifetime.scope.serverId,
    accountLifetime: lifetime,
  });
  const addressed = React.useMemo(
    () => ({ artifact }),
    [artifact],
  );
  return (
    <SavedWidget
      artifact={artifact}
      scope={lifetime.scope}
      appRuntime={runtime}
      accountLifetime={lifetime}
      addressed={addressed}
    />
  );
}

function SavedWidget(
  props: Readonly<{ artifact: DecryptedArtifact; scope: ServerAccountScope }> &
    Pick<WidgetSurfaceProps, 'appRuntime' | 'accountLifetime' | 'addressed'>,
) {
  const { id: artifactId, bodyVersion } = props.artifact;
  const { serverId, accountId } = props.scope;
  const scope = React.useMemo<WidgetSurfaceRefV1>(
    () => ({ serverId, accountId, owner: { kind: 'home' } }),
    [accountId, serverId],
  );
  const instance = React.useMemo<WidgetInstanceV1>(
    () => ({
      v: 1,
      id: `artifact-view:${artifactId}`,
      definition: { kind: 'artifact', artifactId },
      bindings: {},
    }),
    [artifactId],
  );
  return (
    <WidgetSurface
      scope={scope}
      instance={instance}
      descriptor={null}
      providedContext={EMPTY_CONTEXT}
      recordRevision={`${artifactId}:${bodyVersion ?? 0}`}
      presentation="content"
      appRuntime={props.appRuntime}
      accountLifetime={props.accountLifetime}
      addressed={props.addressed}
      testID="artifact:widget-surface"
    />
  );
}
