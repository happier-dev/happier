import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

import { PluginContributionLocalIdSchema } from '../../plugins/contributionIdentity.js';
import { asProtocolZod, projectZodProtocolSchema } from '../../plugins/actions/internalProtocolZodAdapter.js';
import {
  ComposerAttachmentAuthorValueV1Schema,
  MAX_COMPOSER_ATTACHMENT_INSTANCES_V1,
} from '../../runtime/input/composerAttachmentV1.js';

/** One attachment draft authored by the authenticated plugin caller. */
export const PluginSessionInputAttachmentV1Schema = lazyZodSchema(() => z.strictObject({
  attachmentLocalId: asProtocolZod(PluginContributionLocalIdSchema),
  value: ComposerAttachmentAuthorValueV1Schema,
}));
export type PluginSessionInputAttachmentV1 = z.infer<typeof PluginSessionInputAttachmentV1Schema>;
export type PluginSessionInputAttachmentAuthoringV1 = z.input<typeof PluginSessionInputAttachmentV1Schema>;

/** The one attachment-list boundary shared by every Session-input surface. */
export const PluginSessionInputAttachmentsV1Schema = lazyZodSchema(() => z.array(PluginSessionInputAttachmentV1Schema).check(z.minLength(1), z.maxLength(MAX_COMPOSER_ATTACHMENT_INSTANCES_V1)));
/** Delegating Actions compose the same author admission, not a second attachment grammar. */
export const PluginSessionInputAttachmentsV1ProtocolSchema = projectZodProtocolSchema(PluginSessionInputAttachmentsV1Schema);

/** Text or at least one attachment is content; whitespace alone is not. */
export function hasSessionInputContentV1(input: Readonly<{
  text: string;
  attachmentCount: number;
}>): boolean {
  return input.text.trim().length > 0 || input.attachmentCount > 0;
}

export function countSessionStructuredInputAttachmentsV1(value: unknown): number {
  const structured = value && typeof value === 'object'
    ? value as { composerAttachments?: unknown; sessionAttachments?: unknown; browserContext?: unknown }
    : null;
  const browser = structured?.browserContext && typeof structured.browserContext === 'object'
    ? structured.browserContext as { attachments?: unknown }
    : null;
  return (Array.isArray(structured?.composerAttachments) ? structured.composerAttachments.length : 0)
    + (Array.isArray(structured?.sessionAttachments) ? structured.sessionAttachments.length : 0)
    + (Array.isArray(browser?.attachments) ? browser.attachments.length : 0);
}

/** Applies the canonical content rule to Session-input authoring shapes. */
export function requireSessionInputContent(
  value: Readonly<{ text?: unknown; message?: unknown; attachments?: unknown; structuredInput?: unknown; homePictureUploadIds?: unknown }>,
  context: z.core.$RefinementCtx,
): void {
  const raw = typeof value.text === 'string' ? value.text : value.message;
  const text = typeof raw === 'string' ? raw : '';
  const attachmentCount = (Array.isArray(value.attachments) ? value.attachments.length : 0)
    + countSessionStructuredInputAttachmentsV1(value.structuredInput)
    + (Array.isArray(value.homePictureUploadIds) ? value.homePictureUploadIds.length : 0);
  if (hasSessionInputContentV1({ text, attachmentCount })) return;
  context.addIssue({
    code: 'custom',
    path: [typeof value.text === 'string' || value.message === undefined ? 'text' : 'message'],
    message: 'A Session input must carry non-empty text or at least one attachment',
  });
}
