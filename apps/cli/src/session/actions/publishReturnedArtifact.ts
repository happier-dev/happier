import type { ArtifactSavedByV1 } from '@happier-dev/protocol';
import { ARTIFACT_RETURNED_BODY_VERSION_V1, type ArtifactReturnPublicationV1, type ReturnedCheckV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';

import type { AccountArtifactStore, ArtifactWriteContent } from '@/api/artifacts/accountArtifactStore';

type ReturnedArtifactContent = ArtifactWriteContent & Pick<Parameters<AccountArtifactStore['create']>[0], 'header' | 'source'>;

export async function publishReturnedArtifact({ store, publication, readContent, savedBy, checks, signal }: Readonly<{
  store: AccountArtifactStore;
  publication: ArtifactReturnPublicationV1;
  readContent: () => ReturnedArtifactContent | Promise<ReturnedArtifactContent>;
  savedBy?: ArtifactSavedByV1;
  checks?: readonly ReturnedCheckV1[];
  signal?: AbortSignal;
}>) {
  const { returned, eventId, outputIndex, projectKey } = publication;
  const { by } = returned;
  // A report position keeps the same id even when the content changes or goes away.
  const source = JSON.stringify(['returned', by.kind, by.id, eventId, outputIndex]);
  const { artifactId, kept, mime } = await store.lookupReturnedFile(source, ARTIFACT_RETURNED_BODY_VERSION_V1, signal);
  if (kept) return { artifactId, revision: { headerVersion: 1, bodyVersion: ARTIFACT_RETURNED_BODY_VERSION_V1 },
    ...(mime ? { mime } : {}) };
  const content = await readContent();
  signal?.throwIfAborted();
  const created = await store.create({ ...content, artifactId, returned, savedBy, checks,
    ...(projectKey ? { filing: { projectKey } } : {}), ...(signal ? { signal } : {}) });
  const contentMime = content.header.mime;
  return { ...created, ...(typeof contentMime === 'string' ? { mime: contentMime } : {}) };
}
