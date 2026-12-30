import type { ImageMarksDocumentV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { flattenAnnotatedImage } from '@/components/ui/media/annotation/flattenImage';
import { formatFlattenedStepNotes } from '@/components/ui/media/annotation/imageMarkDisclosure';
import type { ImageAnnotationSource } from '@/components/ui/media/annotation/types';
import type { ExactSessionMachineTargetIdentity } from '@/sync/ops/sessionMachineTarget';
import { readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { getActiveServerAccountScope } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerAccountScopesEqual } from '@/sync/domains/scope/serverAccountScope';
import { flushAttachmentDraftsForKey } from '../attachments/attachmentDraftMemoryStore';
import { resolveSessionAttachmentDraftScope, sessionAttachmentDraftKey } from '../attachments/sessionAttachmentDraftStore';
import { appendToSessionDraft, type SessionDraftAppendInput } from './appendToSessionDraft';

/** Copy hosts and session-image Actions share the same flatten and draft append. */
export async function copyAnnotatedPicture(input: Readonly<{
  source: ImageAnnotationSource; document: ImageMarksDocumentV1; name: string; sessionTarget: ExactSessionMachineTargetIdentity;
  /** Words that lead the copy's note (a video frame's time); the numbered comments follow, numbered as on the picture. */
  caption?: string;
  signal?: AbortSignal;
}>): Promise<Readonly<{ ok: true; status: 'appended'; imageNumber?: number }> | Readonly<{ ok: false; reason: string }>> {
  const flattened = await flattenAnnotatedImage(input.source, input.document);
  if (!flattened.ok) return flattened;
  const note = [input.caption, formatFlattenedStepNotes(input.document, { image: input.source })].filter(Boolean).join('\n');
  const draft: SessionDraftAppendInput = { sessionTarget: input.sessionTarget, items: [{ kind: 'image', source: {
    kind: 'memory', bytes: flattened.png, name: `${input.name.replace(/\.[^.]+$/, '')}.png`, mimeType: 'image/png',
  }, ...(note ? { note } : {}) }] };
  input.signal?.throwIfAborted();
  const appended = areServerAccountScopesEqual(getActiveServerAccountScope(), input.sessionTarget)
    ? await appendToSessionDraft(draft)
    : await appendPictureToInactiveHome(draft, input.signal).catch(error => {
      input.signal?.throwIfAborted();
      return { status: 'invalidOperation' as const, reason: readActionErrorCodeV1(error) ?? 'annotation.targetUnavailable' };
    });
  if (!appended) return { ok: false, reason: 'annotation.targetUnavailable' };
  return appended.status === 'applied' ? { ok: true, status: 'appended', imageNumber: appended.imageNumbers[0] }
    : { ok: false, reason: appended.status === 'invalidOperation' ? appended.reason : appended.status };
}

async function appendPictureToInactiveHome(draft: SessionDraftAppendInput, signal?: AbortSignal) {
  const [{ captureActionAccountTransport }, { mutateInactiveSessionDraft }] = await Promise.all([
    import('@/sync/ops/actions/actionAccountContext'),
    import('@/sync/ops/sessionDrafts/runWithSessionDraftRepositoryScopedRuntime'),
  ]);
  const account = await captureActionAccountTransport(draft.sessionTarget, signal);
  try {
    return await mutateInactiveSessionDraft({
      binding: account.accountLifetime,
      activeRequest: account.request,
      sessionId: draft.sessionTarget.sessionId,
      apply: async sessionBinding => {
        const appended = await appendToSessionDraft({ ...draft, sessionBinding });
        if (appended.status === 'applied') {
          const key = sessionAttachmentDraftKey(resolveSessionAttachmentDraftScope(draft.sessionTarget));
          await flushAttachmentDraftsForKey(key);
        }
        return appended;
      },
    });
  } finally { account.dispose(); }
}
