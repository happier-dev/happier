import * as React from 'react';
import type { CommunityIndexGalleryMediaV1 } from '@happier-dev/protocol/registries';

import type { HostedInlineDocumentFrameUnavailableCode } from '@/components/plugins/hostedWeb/hostedInlineDocumentFrameTypes';
import { decodeBase64 } from '@/encryption/base64';

import { storeGalleryUpload } from './storeListingGallery';

export type StoreFrozenDesignGalleryFailure = HostedInlineDocumentFrameUnavailableCode | 'render_failed';

export type StoreFrozenDesignGalleryCaptureProps = Readonly<{
  contentBase64: string;
  onComplete: (images: readonly CommunityIndexGalleryMediaV1[]) => void;
  onFailure: (reason: StoreFrozenDesignGalleryFailure) => void;
}>;

export function StoreFrozenDesignGalleryCapture({ contentBase64, onComplete, onFailure }: StoreFrozenDesignGalleryCaptureProps) {
  React.useEffect(() => {
    const capture = new AbortController();
    void import('@happier-dev/plugins-design/published-content').then(async ({ renderPublishedDesignGalleryV1 }) => {
      if (capture.signal.aborted) return;
      const images = await renderPublishedDesignGalleryV1(document, decodeBase64(contentBase64), capture.signal);
      if (!capture.signal.aborted) onComplete(images.map(image => storeGalleryUpload(image, 'image/png')));
    }).catch(() => {
      if (!capture.signal.aborted) onFailure('render_failed');
    });
    return () => capture.abort();
  }, [contentBase64, onComplete, onFailure]);
  return null;
}
