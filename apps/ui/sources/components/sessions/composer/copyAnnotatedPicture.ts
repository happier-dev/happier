import type { ImageMarksDocumentV1 } from '@happier-dev/protocol/sessions/media/imageMarksV1';
import { flattenAnnotatedImage } from '@/components/ui/media/annotation/flattenImage';
import { formatFlattenedStepNotes } from '@/components/ui/media/annotation/imageMarkDisclosure';
import type { ImageAnnotationSource } from '@/components/ui/media/annotation/types';
import type { ExactSessionMachineTargetIdentity } from '@/sync/ops/sessionMachineTarget';
import { appendToSessionDraft } from './appendToSessionDraft';

/** Copy hosts and session-image Actions share the same flatten and draft append. */
export async function copyAnnotatedPicture(input: Readonly<{
  source: ImageAnnotationSource; document: ImageMarksDocumentV1; name: string; sessionTarget: ExactSessionMachineTargetIdentity;
  /** Words that lead the copy's note (a video frame's time); the numbered comments follow, numbered as on the picture. */
  caption?: string;
}>): Promise<Readonly<{ ok: true; status: 'appended'; imageNumber?: number }> | Readonly<{ ok: false; reason: string }>> {
  const flattened = await flattenAnnotatedImage(input.source, input.document);
  if (!flattened.ok) return flattened;
  const note = [input.caption, formatFlattenedStepNotes(input.document, { image: input.source })].filter(Boolean).join('\n');
  const appended = await appendToSessionDraft({ sessionTarget: input.sessionTarget, items: [{ kind: 'image', source: {
    kind: 'memory', bytes: flattened.png, name: `${input.name.replace(/\.[^.]+$/, '')}.png`, mimeType: 'image/png',
  }, ...(note ? { note } : {}) }] });
  return appended.status === 'applied' ? { ok: true, status: 'appended', imageNumber: appended.imageNumbers[0] }
    : { ok: false, reason: appended.status === 'invalidOperation' ? appended.reason : appended.status };
}
