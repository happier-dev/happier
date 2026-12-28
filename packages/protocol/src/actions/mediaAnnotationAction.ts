import { lazyActionSpecArray } from './lazyActionSpecValue.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { EntityDragScopeV1Schema } from '../plugins/ui/entityDragDrop.js';
import { ComposerRefV1Schema } from '../plugins/ui/composer.js';
import { asProtocolZod } from '../plugins/actions/internalProtocolZodAdapter.js';
import { ImageMarksDocumentV1Schema, ImageMarksImageV1Schema, ImageMarksOperationV1Schema, ImageMarkVoiceV1Schema } from '../sessions/media/imageMarksV1.js';
import type { PreNormalizedActionSpec } from './actionSpecs.js';

const identity = () => z.string().check(z.minLength(1));
const captureTarget = z.strictObject({ kind: z.literal('capture'), captureRef: identity() });
export const MediaAnnotationTargetV1Schema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('composerAttachment'), ref: asProtocolZod(ComposerRefV1Schema), attachmentId: identity() }),
  z.strictObject({ kind: z.literal('sessionImage'), sessionId: identity(), mediaId: identity() }),
  // One frame of a video a Session received, at a time in milliseconds: marked like a picture and copied into a Session.
  z.strictObject({ kind: z.literal('sessionVideoFrame'), sessionId: identity(), mediaId: identity(), timeMs: z.number().check(z.int(), z.minimum(0)) }),
  z.strictObject({ kind: z.literal('browserView'), browserSessionId: identity(), viewId: identity() }),
  captureTarget,
  z.strictObject({ kind: z.literal('recordingFrame'), captureRef: identity(), sourceTimeMs: z.number().check(z.int(), z.minimum(0)) }),
]));
const address = { scope: EntityDragScopeV1Schema, target: MediaAnnotationTargetV1Schema };
const edits = { operations: z.optional(z.array(ImageMarksOperationV1Schema)), reset: z.optional(z.literal(true)) };
function hasOneEdit(input: { operations?: unknown; reset?: true | undefined }) {
  return (input.operations !== undefined) !== (input.reset === true);
}
export const MediaAnnotationReadInputV1Schema = lazyZodSchema(() => z.strictObject(address));
export const MediaAnnotationApplyInputV1Schema = lazyZodSchema(() => z.strictObject({
  ...address,
  ...edits,
  cause: z.optional(z.enum(['edit', 'undo', 'redo'])),
  into: z.optional(z.strictObject({ sessionId: identity() })),
}).check(z.refine(input => hasOneEdit(input)
  && ((input.target.kind !== 'sessionImage' && input.target.kind !== 'sessionVideoFrame') || input.into !== undefined)
  && (input.target.kind !== 'recordingFrame' || input.into === undefined)
  && (input.target.kind !== 'capture' || input.into === undefined)
  && (input.cause === undefined || input.target.kind === 'recordingFrame'))));
const unavailable = z.strictObject({ status: z.literal('unavailable'), reason: z.enum([
  'annotation.targetUnavailable', 'annotation.personMarks', 'flatten.canvasUnavailable', 'flatten.decodeFailed',
]) });
export const MediaAnnotationReadResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ document: z.optional(ImageMarksDocumentV1Schema), image: ImageMarksImageV1Schema, hasBlur: z.boolean() }), unavailable,
]));
export const MediaAnnotationApplyResultV1Schema = lazyZodSchema(() => z.union([
  z.strictObject({ status: z.enum(['replaced', 'appended', 'reverted']), imageNumber: z.optional(z.number().check(z.int(), z.positive())) }), unavailable,
]));
export type MediaAnnotationReadInputV1 = z.infer<typeof MediaAnnotationReadInputV1Schema>;
export type MediaAnnotationApplyInputV1 = z.infer<typeof MediaAnnotationApplyInputV1Schema>;
export type MediaAnnotationReadResultV1 = z.infer<typeof MediaAnnotationReadResultV1Schema>;
export type MediaAnnotationApplyResultV1 = z.infer<typeof MediaAnnotationApplyResultV1Schema>;
export type MediaAnnotationActionRequestV1 = Readonly<
  | { actionId: 'media.annotation.read'; input: MediaAnnotationReadInputV1 }
  | { actionId: 'media.annotation.apply'; input: MediaAnnotationApplyInputV1 }
>;
const client = { executionPlacement: 'client', placements: [],
  surfaces: { ui: true, voice: true, agent: true, mcp: true, cli: true, rpc: false },
  approval: { result: 'required' }, safety: 'safe', sideEffectClass: 'external',
} as const;
const fields = [
  { path: 'scope', title: 'Account scope', widget: 'json', required: true },
  { path: 'target', title: 'Picture occurrence', widget: 'json', required: true },
] as const;
const editFields = [
  { path: 'operations', title: 'Mark operations', widget: 'json', required: false },
  { path: 'reset', title: 'Remove every mark and restore the original picture', widget: 'boolean', required: false },
] as const;
function createMediaAnnotationActionSpecs() {
  const markChangeKinds = ['mark.add', 'mark.update'] as const;
  const voiceOperations = z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.enum(markChangeKinds), mark: ImageMarkVoiceV1Schema }),
    ...ImageMarksOperationV1Schema._zod.def.options.filter(operation =>
      !markChangeKinds.some(kind => operation.shape.kind._zod.def.values[0] === kind)),
  ]);
  return [{
  ...client, id: 'media.annotation.read', title: 'Read picture marks',
  description: 'Read the editable marks and original image dimensions of a picture occurrence without opening an annotator.',
  cli: { commands: [{ path: ['media', 'annotation', 'read'], visibility: 'canonical' }] },
  bindings: { mcpToolName: 'media_annotation_read', voiceActionById: 'mounted_client' },
  surfaceBindings: { voice: { inputSchema: z.strictObject({ target: captureTarget }), inputHints: { fields: [fields[1]] } } },
  inputSchema: MediaAnnotationReadInputV1Schema, outputSchema: MediaAnnotationReadResultV1Schema,
  inputHints: { description: 'See an image’s editable marks and original dimensions without opening the editor.', title: 'Read picture marks', fields: [...fields] },
}, {
  ...client, id: 'media.annotation.apply', title: 'Apply picture marks',
  description: 'Apply image-space mark operations through the same flatten and picture replacement used by the annotator. Blur is burned into PNG pixels. Numbered comments are step marks with an optional note: add, edit or remove one with mark.add, mark.update or mark.remove; removing a step renumbers the rest. Reset restores the original. Session images and Session video frames (a received video at timeMs) require an into Session and create a copy; source messages are never changed.',
  cli: { commands: [{ path: ['media', 'annotation', 'apply'], visibility: 'canonical' }] },
  bindings: { mcpToolName: 'media_annotation_apply', voiceActionById: 'mounted_client' },
  prompting: { voiceToolSchema: 'inline' },
  surfaceBindings: { voice: {
    inputSchema: z.strictObject({ target: captureTarget, ...edits, operations: z.optional(z.array(voiceOperations)) }).check(z.refine(hasOneEdit)),
    inputHints: { fields: [fields[1], ...editFields] },
  } },
  inputSchema: MediaAnnotationApplyInputV1Schema, outputSchema: MediaAnnotationApplyResultV1Schema,
  inputHints: { description: 'Apply, remove or reset marks on a picture. Blur becomes part of the output image. Marking a Session image or frame creates a copy.', title: 'Apply picture marks', fields: [...fields,
    ...editFields,
    { path: 'into', title: 'Copy destination', widget: 'json', required: false },
  ] },
}] as const satisfies readonly PreNormalizedActionSpec[];
}

export const MEDIA_ANNOTATION_ACTION_SPECS: ReturnType<typeof createMediaAnnotationActionSpecs> = lazyActionSpecArray(createMediaAnnotationActionSpecs);
