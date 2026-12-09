import { decodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { materializeRegistryWorkflowV1 } from '@happier-dev/protocol/registries';
import { ENGLISH_WORK_MAP_LABELS_V1, projectWorkMapV1 } from '@happier-dev/protocol/workflows/workMapProjectionV1';

/**
 * Lazily loads the exact live Community version payload and mounts the shared read-only viewer
 * (Workflow map or Design preview) into `container`. Refuses before mounting if the version is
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

  if (payload.kind === 'workflow') {
    const definition = 'format' in payload
      ? materializeRegistryWorkflowV1(
        payload,
        new Map((payload.members ?? []).map(member => [member.key, member.key])),
      )?.definition
      : payload.definition;
    if (!definition || controller.signal.aborted) return dispose;
    const { mountReadOnlyWorkflowMap } = await import('../../../ui/sources/components/workflows/flow/readOnlyWorkflowMapBrowser');
    if (controller.signal.aborted) return dispose;
    unmountViewer = mountReadOnlyWorkflowMap(container, projectWorkMapV1(definition, ENGLISH_WORK_MAP_LABELS_V1));
    return dispose;
  }

  if (payload.kind === 'designTemplate') {
    const [{ openPublishedDesignPreviewV1 }, { default: designPreviewBrowser }] = await Promise.all([
      import('../../../../packages/plugins/design/src/artifacts/publishedDesignContentV1'),
      import('../../../../packages/plugins/design/src/render/designPreviewBrowser'),
    ]);
    if (controller.signal.aborted) return dispose;
    const { preview } = openPublishedDesignPreviewV1('designTemplate', decodeBase64(payload.contentBase64));
    if (!preview) return dispose;
    const body = typeof preview.body === 'string'
      ? { kind: 'text', text: preview.body }
      : preview.bytes && preview.body
        ? { kind: 'binary', bytes: preview.bytes, mime: preview.body.mime }
        : null;
    if (!body) return dispose;
    const cleanup = designPreviewBrowser.mount(container, {
      header: preview.header,
      title: item.title || 'Design preview',
      body,
      networkOff: true,
      signal: controller.signal,
    });
    if (cleanup) unmountViewer = cleanup;
    return dispose;
  }

  return dispose;
}
