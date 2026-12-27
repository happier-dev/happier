import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ImageMarksDocumentV1 } from '@happier-dev/protocol';
import { flattenAnnotatedImage } from '@/components/ui/media/annotation/flattenImage.web';
import { installImageAnnotationCanvasBoundary } from '@/dev/testkit/mocks/imageAnnotationCanvas';
import type { AttachmentDraft } from './attachmentDraftModel';
import { appendPictureStepNotes } from './pictureStepNotes';

const picture = (
  id: string,
  document?: ImageMarksDocumentV1,
  browser = false,
): AttachmentDraft => {
  const source = {
    kind: 'memory' as const,
    name: `${id}.png`,
    bytes: new Uint8Array([1]),
    mimeType: 'image/png',
    previewUri: 'data:image/png;base64,AQ==',
  };
  return {
    id,
    source,
    status: 'pending',
    ...(document ? { edit: { original: source, document } } : {}),
    ...(browser && document
      ? {
          browserAnnotation: { annotationId: `a-${id}`, image: document.image },
        }
      : {}),
  };
};
const marked = (
  notes: readonly (string | undefined)[],
): ImageMarksDocumentV1 => ({
  v: 1,
  image: { width: 10, height: 10, scale: 1 },
  marks: notes.map((note, index) => ({
    id: `s${index}`,
    kind: 'step',
    at: { x: index, y: 1 },
    color: 'red',
    size: 'm',
    ...(note ? { note } : {}),
  })),
});

describe('picture numbered comments on send', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lists only the exported steps with their original numbers and retains the editable marks', async () => {
    const image = { width: 120, height: 60, scale: 1 };
    const source = { uri: 'blob:picture', ...image };
    const document: ImageMarksDocumentV1 = {
      v: 1,
      image,
      marks: [
        { id: 'outside', kind: 'step', at: { x: 20, y: 30 }, color: 'red', size: 's', note: 'Outside' },
        { id: 'inside', kind: 'step', at: { x: 80, y: 30 }, color: 'red', size: 's', note: 'Inside' },
      ],
    };
    const cropped = { ...document, crop: { x: 60, y: 0, width: 60, height: 60 } };
    const boundary = installImageAnnotationCanvasBoundary({
      ...source, pixels: new Uint8ClampedArray(source.width * source.height * 4),
    });

    expect(await flattenAnnotatedImage(source, document)).toMatchObject({ ok: true, width: 120, height: 60 });
    expect(appendPictureStepNotes('', [picture('uncut', document)])).toBe(
      'Numbered marks on [Image #1]:\n1. Outside\n2. Inside',
    );
    expect(boundary.draws).toHaveLength(2);
    expect(boundary.textDraws).toEqual(['1', '2']);
    expect(await flattenAnnotatedImage(source, cropped)).toMatchObject({ ok: true, width: 60, height: 60 });
    expect(appendPictureStepNotes('', [picture('cropped', cropped)])).toBe(
      'Numbered marks on [Image #1]:\n2. Inside',
    );
    expect(boundary.draws.slice(2)).toEqual([boundary.draws[1]]);
    expect(boundary.textDraws.slice(2)).toEqual(['2']);
    expect(cropped.marks.map(mark => mark.id)).toEqual(['outside', 'inside']);
  });

  it('sends every picture with numbered steps (bare ones too) as its numbered list after the person text, and nothing else', () => {
    const drafts = [
      picture('plain'),
      picture('bare', marked([undefined])),
      picture('noted', marked(['Steer here', undefined])),
      picture('browser', marked(['Already in the marks document']), true),
    ];
    expect(appendPictureStepNotes('Enter should queue.  ', drafts)).toBe(
      'Enter should queue.\n\nNumbered marks on [Image #2]:\n1. (no note)\n\nNumbered marks on [Image #3]:\n1. Steer here\n2. (no note)',
    );
    expect(
      appendPictureStepNotes('', [picture('noted', marked(['Only this']))]),
    ).toBe('Numbered marks on [Image #1]:\n1. Only this');
    expect(appendPictureStepNotes('Unchanged', [picture('plain'), picture('unmarked', marked([]))])).toBe('Unchanged');
  });
});
