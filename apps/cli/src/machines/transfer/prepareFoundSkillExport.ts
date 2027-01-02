import { randomUUID } from 'node:crypto';
import type { FoundSkillDownloadRequestV1 } from '@happier-dev/protocol/prompts/library/skills/foundSkillTransferV1';

import { resolveFoundSkillDownloadSource } from '@/prompts/skills/native/resolveFoundSkillDownloadSource';
import type { DirectTransferServerLifecycle } from './directTransferServerLifecycle';
import { publishPreparedDownloadSource } from './publishPreparedDownloadSource';

/** Publish the scanner-authorized Found bundle through the incumbent export lifecycle. */
export async function prepareFoundSkillExport(params: Readonly<{
  lifecycle: Pick<DirectTransferServerLifecycle, 'publishTransferWhenReady'>;
  request: FoundSkillDownloadRequestV1;
  home?: null;
  signal?: AbortSignal;
}>) {
  const resolvedSource = await resolveFoundSkillDownloadSource({
    request: params.request,
    home: params.home,
    ...(params.signal ? { signal: params.signal } : {}),
  });
  if (!resolvedSource.success) {
    throw Object.assign(new Error(resolvedSource.error), {
      ...('code' in resolvedSource ? { code: resolvedSource.code } : {}),
    });
  }
  return await publishPreparedDownloadSource({
    lifecycle: params.lifecycle,
    transferId: `prompt-asset-download:${randomUUID()}`,
    source: resolvedSource.source,
  });
}
