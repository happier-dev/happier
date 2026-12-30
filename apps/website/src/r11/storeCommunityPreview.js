/**
 * Lazily loads the exact live Community version payload and presents it through the Store payload
 * owner and Artifact viewer registry. Refuses before any viewer module loads when the version is
 * restricted or not found, and reports a version or viewer that cannot load through `onFailure`
 * instead of rejecting, so the caller can show it.
 */
export async function mountCommunityPayloadPreview({ container, item, readPayload, onRefusal, onFailure }) {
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

  try {
    await mountPayload();
  } catch (error) {
    if (!controller.signal.aborted) onFailure?.(error);
  }
  return dispose;

  async function mountPayload() {
    const result = await readPayload(item.slug, item.version, controller.signal);
    if (controller.signal.aborted || !result) return;
    if ('status' in result && (result.status === 'restricted' || result.status === 'not_found')) {
      onRefusal?.(result);
      return;
    }

    const payload = result.payload;
    if (!payload || typeof payload !== 'object') return;
    if (payload.kind === 'asset') {
      const { mountCommunityAssetPackGallery } = await import('./storeCommunityAssetPackGallery');
      if (!controller.signal.aborted) unmountViewer = mountCommunityAssetPackGallery(container, payload);
      return;
    }

    const { isStoreArtifactPayload, isStoreExactDocumentPayload, openStorePayloadPreview } =
      await import('../../../ui/sources/components/store/catalog/storePayloadPreview.ts');
    if (controller.signal.aborted) return;
    if (isStoreExactDocumentPayload(payload)) {
      const preview = await openStorePayloadPreview(payload, item.title || 'Store preview');
      if (controller.signal.aborted || !preview) return;
      const disclosure = document.createElement('details');
      disclosure.className = 'store-public-content';
      const label = document.createElement('summary');
      label.textContent = 'What is public';
      const text = document.createElement('pre');
      text.textContent = preview.exactText;
      disclosure.append(label, text);
      container.append(disclosure);
      unmountViewer = () => disclosure.remove();
      return;
    }
    if (!isStoreArtifactPayload(payload)) return;
    const preview = await openStorePayloadPreview(payload, item.title || 'Store preview');
    if (controller.signal.aborted || !preview?.artifact) return;
    const { artifactReadOnlyViewerLoaders } =
      await import('../../../ui/sources/components/artifacts/artifactReadOnlyViewerLoaders.generated.js');
    if (controller.signal.aborted) return;

    const { artifact, binaryBytes } = preview;
    const header = artifact.rawHeader;
    const loadViewer = typeof header?.kind === 'string' ? artifactReadOnlyViewerLoaders.get(header.kind) : undefined;
    const body = typeof artifact.body === 'string'
      ? { kind: 'text', text: artifact.body }
      : binaryBytes && artifact.body
        ? { kind: 'binary', bytes: binaryBytes, mime: artifact.body.mime }
        : null;
    if (!loadViewer || !body) return;

    const viewer = await loadViewer();
    if (controller.signal.aborted) return;
    unmountViewer = viewer.mount(container, {
      header,
      title: artifact.title || item.title || 'Store preview',
      body,
      networkOff: true,
      signal: controller.signal,
    });
    container.querySelector('[data-workflow-poster]')?.remove();
  }
}
