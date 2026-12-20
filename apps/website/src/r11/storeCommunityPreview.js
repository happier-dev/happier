/**
 * Lazily loads the exact live Community version payload and presents it through the Store payload
 * owner and Artifact viewer registry. Refuses before any viewer module loads when the version is
 * restricted or not found.
 */
export async function mountCommunityPayloadPreview({ container, item, readPayload, onRefusal }) {
  const controller = new AbortController();
  let unmountViewer = null;

  const dispose = () => {
    controller.abort();
    if (unmountViewer) {
      const fn = unmountViewer;
      unmountViewer = null;
      fn();
    }
  };

  const result = await readPayload(item.slug, item.version, controller.signal);
  if (controller.signal.aborted || !result) return dispose;
  if ('status' in result && (result.status === 'restricted' || result.status === 'not_found')) {
    onRefusal?.(result);
    return dispose;
  }

  const payload = result.payload;
  if (!payload || typeof payload !== 'object') return dispose;
  if (payload.kind === 'asset') {
    const { mountCommunityAssetPackGallery } = await import('./storeCommunityAssetPackGallery');
    if (!controller.signal.aborted) unmountViewer = mountCommunityAssetPackGallery(container, payload);
    return dispose;
  }

  const [{ isStoreArtifactPayload, openStorePayloadPreview }, { artifactReadOnlyViewerLoaders }] = await Promise.all([
    import('../../../ui/sources/components/store/catalog/storePayloadPreview.ts'),
    import('../../../ui/sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.js'),
  ]);
  if (controller.signal.aborted || !isStoreArtifactPayload(payload)) return dispose;
  const preview = await openStorePayloadPreview(payload, item.title || 'Store preview');
  if (controller.signal.aborted || !preview?.artifact) return dispose;

  const { artifact, binaryBytes } = preview;
  const header = artifact.rawHeader;
  const loadViewer = typeof header?.kind === 'string' ? artifactReadOnlyViewerLoaders.get(header.kind) : undefined;
  const body = typeof artifact.body === 'string'
    ? { kind: 'text', text: artifact.body }
    : binaryBytes && artifact.body
      ? { kind: 'binary', bytes: binaryBytes, mime: artifact.body.mime }
      : null;
  if (!loadViewer || !body) return dispose;

  const viewer = await loadViewer();
  if (controller.signal.aborted) return dispose;
  unmountViewer = viewer.mount(container, {
    header,
    title: artifact.title || item.title || 'Store preview',
    body,
    networkOff: true,
    signal: controller.signal,
  });

  return dispose;
}
