import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { HappierHtmlSandboxFrame } from '@happier-dev/plugin-ui/presentation';

import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import { normalizeUiSurfaceCapabilityRequestV1 } from '@happier-dev/protocol/plugins/contributions/ui/hostedHtmlCapabilitiesV1';
import { BrowserFrameLoading } from '@/components/browser/frame/BrowserFrameLoading';
import { HostedFrameHost } from '@/components/ui/surfaces/framed/HostedFrameHost';
import { resolveReasonCopy } from '@/sync/domains/surfaces/copy/resolveReasonCopy';

export type HtmlDocumentFrameState =
  | Readonly<{ phase: 'loading' | 'failed' }>
  | Readonly<{ phase: 'ready'; bundle: ArtifactHtmlBundleV1 }>;

/**
 * The one sandbox for HTML written by agents or other people (Artifacts, workspace files):
 * scripts run in an opaque origin with no host bridge, popups or top navigation, and network
 * only as the bundle's own saved policy allows (none when it states none).
 */
export function HtmlDocumentFrame(
  props: Readonly<{
    state: HtmlDocumentFrameState;
    /** Identity of the document version: a new key mounts a fresh guest. */
    frameKey: string;
    title: string;
    testID: string;
    frameTestID: string;
    onError: () => void;
    /** Given why this device can't show any such page, when that is the cause: trying again changes nothing then. */
    failure: React.ReactNode | ((deviceReason: string | null) => React.ReactNode);
    loading: React.ReactNode;
    height?: number;
  }>,
) {
  const { theme } = useUnistyles();
  const state = props.state;
  const [deviceReason, setDeviceReason] = React.useState<string | null>(null);
  const requestedCapabilities =
    state.phase === 'ready' ? state.bundle.requestedCapabilities : undefined;
  const networkPolicy = React.useMemo(
    () => normalizeUiSurfaceCapabilityRequestV1(requestedCapabilities),
    [requestedCapabilities],
  );
  return (
    <HappierHtmlSandboxFrame
      testID={props.testID}
      title={props.title}
      // A document opened on its own reads on paper. The frame paints nothing: a page inside a card shows its card.
      backgroundColor={theme.colors.surface.base}
      state={state}
      onError={props.onError}
      failure={typeof props.failure === 'function' ? props.failure(deviceReason) : props.failure}
      loading={props.loading}
      height={props.height}
      host={{
        renderFrame: ({ title, onError, nativeStyle }) =>
          state.phase === 'ready' ? (
            <View style={nativeStyle}>
              <UntilLoaded key={props.frameKey} testID={props.frameTestID}>{onLoad => <HostedFrameHost
                title={title}
                bundle={state.bundle}
                network={
                  networkPolicy?.network === 'origins'
                    ? undefined
                    : (networkPolicy?.network ?? 'none')
                }
                networkOrigins={networkPolicy?.networkOrigins}
                testID={props.frameTestID}
                sandbox={{
                  scripts: true,
                  sameOrigin: false,
                  popups: false,
                  topNavigation: false,
                  mixedContent: false,
                }}
                security={{
                  allowedNavigationOrigins: [],
                  allowedCallbackOrigins: [],
                  allowedConnectOrigins: [],
                  csp: {
                    connectSrc: 'none',
                    allowDataUrls: true,
                    allowBlobUrls: false,
                    allowInlineStyles: true,
                    allowEval: false,
                  },
                  sourceMaps: 'disabled',
                  mixedContent: 'deny',
                }}
                onError={onError}
                onUnexpectedNavigation={onError}
                onNativeHostedHtmlUnavailable={code => {
                  setDeviceReason(code === 'hosted_web_profile_isolation_unavailable'
                    ? resolveReasonCopy({ kind: 'pluginRuntime', reasonCode: code }).message : null);
                  onError();
                }}
                onLoad={onLoad}
              />}</UntilLoaded>
            </View>
          ) : null,
      }}
    />
  );
}

/** The frame shows nothing until its document has arrived. It says so behind the frame, so whatever is already drawn covers it. */
function UntilLoaded(props: Readonly<{ testID: string; children: (onLoad: () => void) => React.ReactNode }>) {
  const [loaded, setLoaded] = React.useState(false);
  const markLoaded = React.useCallback(() => setLoaded(true), []);
  return (
    <>
      {loaded ? null : (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <BrowserFrameLoading testID={props.testID} />
        </View>
      )}
      {props.children(markLoaded)}
    </>
  );
}
