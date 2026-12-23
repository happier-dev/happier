import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import type { ArtifactHtmlBundleV1 } from '@happier-dev/protocol/artifacts/artifactHtmlV1';
import type { PluginUiHostApiWireIdentityV1 } from '@happier-dev/protocol/plugins/ui';
import { z } from 'zod/v4';

import { createInlineHostedHtmlSecurityPolicy } from '@/components/browser/adapters/HostedPluginTargetSecurity';
import { HostedFrameHost } from '@/components/ui/surfaces/framed/HostedFrameHost';
import { decodeBase64, encodeBase64 } from '@/encryption/base64';
import { randomUUID } from '@/platform/randomUUID';
import { t } from '@/text';

import type { StoreFrozenDesignGalleryCaptureProps } from './StoreFrozenDesignGalleryCapture';
import { storeGalleryUpload } from './storeListingGallery';

const result = z.strictObject({ pngs: z.array(z.string().min(1).base64()) });
const security = createInlineHostedHtmlSecurityPolicy([]);
const sandbox = { scripts: true, sameOrigin: false, popups: false, topNavigation: false, mixedContent: false };
const readyMessages = new Set(['ready']);
const utf8 = new TextEncoder();

function renderBundle(expressions: readonly string[], identity: PluginUiHostApiWireIdentityV1): ArtifactHtmlBundleV1 {
  const ready = JSON.stringify({ version: 1, kind: 'ready', sequence: 1, identity });
  // Render operations contain string-quoted scene data and stay in a separate bundled script, outside HTML parsing.
  const script = `const ready = ${ready};
    const send = payload => window.ReactNativeWebView.postMessage(JSON.stringify({...ready, payload}));
    async function render() {
      const pngs = [];
      for (const capture of [${expressions.map(expression => `() => (${expression})`).join(',')}]) {
        pngs.push(await capture());
      }
      send({ pngs });
    }
    render().catch(() => send(null));`;
  return { v: 1, entrypoint: 'index.html', files: {
    'index.html': { mime: 'text/html', contentBase64: encodeBase64(utf8.encode('<!doctype html><script src="capture.js"></script>')) },
    'capture.js': { mime: 'application/javascript', contentBase64: encodeBase64(utf8.encode(script)) },
  } };
}

export function StoreFrozenDesignGalleryCapture({ contentBase64, onComplete, onFailure }: StoreFrozenDesignGalleryCaptureProps) {
  const [request, setRequest] = React.useState<Readonly<{
    contentBase64: string;
    frameCount: number;
    bundle: ArtifactHtmlBundleV1;
    identity: PluginUiHostApiWireIdentityV1;
  }> | null>(null);

  React.useEffect(() => {
    const capture = new AbortController();
    void import('@happier-dev/plugins-design/published-content').then(async ({ compilePublishedDesignGalleryV1 }) => {
      const expressions = await compilePublishedDesignGalleryV1(decodeBase64(contentBase64));
      if (capture.signal.aborted) return;
      if (!expressions.length) {
        onComplete([]);
        return;
      }
      const identity = { instanceId: randomUUID(), mountNonce: randomUUID() };
      setRequest({ contentBase64, frameCount: expressions.length, identity, bundle: renderBundle(expressions, identity) });
    }).catch(() => {
      if (!capture.signal.aborted) onFailure('render_failed');
    });
    return () => capture.abort();
  }, [contentBase64, onComplete, onFailure]);

  if (request?.contentBase64 !== contentBase64) return null;
  return (
    <View pointerEvents="none" importantForAccessibility="no-hide-descendants" accessibilityElementsHidden style={styles.capture}>
      <HostedFrameHost title={t('capabilities.store.community.publish.galleryLabel')}
        bundle={request.bundle} network="none" sandbox={sandbox} security={security} testID="store.gallery.capture"
        onNativeHostedHtmlUnavailable={onFailure}
        bridge={{ expectedOrigin: 'null', identity: request.identity, allowedMessageKinds: readyMessages, onMessage(message) {
          const parsed = result.safeParse(message.payload);
          if (!parsed.success || parsed.data.pngs.length !== request.frameCount) {
            onFailure('render_failed');
            return;
          }
          try {
            onComplete(parsed.data.pngs.map(png => storeGalleryUpload(decodeBase64(png), 'image/png')));
          } catch {
            onFailure('render_failed');
          }
        } }} />
    </View>
  );
}

const styles = StyleSheet.create({
  capture: { position: 'absolute', width: 1, height: 1, opacity: 0 },
});
