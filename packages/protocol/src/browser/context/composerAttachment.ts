import { lazyZodSchema } from '../../lazyZodSchema.js';
import {
  ComposerAttachmentValueV1Schema,
  MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1,
  PortableComposerAttachmentV1Schema,
  type PortableComposerAttachmentV1,
} from '../../runtime/input/composerAttachmentV1.js';
import { z } from '../../zodRuntimePolicy.js';
import { BrowserContextMessagePayloadV1Schema, type BrowserContextMessagePayloadV1 } from './v1.js';

const browserCaptureIdentity = Object.freeze({ pluginId: 'happier.core', localId: 'browser-capture' });

const captureKinds = new Set([
  'browserPageReference',
  'browserTextSelection',
  'browserPageTextSummary',
  'browserSelectedElement',
  'browserDomSnapshotSummary',
  'browserConsoleSummary',
]);

export const BrowserCaptureComposerContextV1Schema = lazyZodSchema(() => BrowserContextMessagePayloadV1Schema.check(
  z.refine(value => value.contexts.every(item => item.sourceAdapterKind === 'userBrowserExtension' && captureKinds.has(item.kind))
    && value.attachments.every(attachment => attachment.structuredBlock === undefined),
  { message: 'A browser capture attachment requires context captured by the browser extension.' }),
  z.refine(value => ComposerAttachmentValueV1Schema.safeParse(value).success,
    { message: 'The browser capture exceeds the portable composer attachment limit.' }),
));

export function isBrowserCaptureComposerAttachment(record: Pick<PortableComposerAttachmentV1, 'attachment'>): boolean {
  return record.attachment.pluginId === browserCaptureIdentity.pluginId
    && record.attachment.localId === browserCaptureIdentity.localId;
}

export function readBrowserCaptureComposerAttachment(record: PortableComposerAttachmentV1): BrowserContextMessagePayloadV1 | null {
  if (!isBrowserCaptureComposerAttachment(record)) return null;
  const parsed = BrowserCaptureComposerContextV1Schema.safeParse(record.value);
  return parsed.success ? parsed.data : null;
}

export function buildBrowserCaptureComposerAttachment(
  context: BrowserContextMessagePayloadV1,
  instanceId: string,
  typeLabel: string,
): PortableComposerAttachmentV1 {
  const page = context.contexts.find(item => item.kind === 'browserPageReference');
  const label = Array.from(page?.title || page?.url || typeLabel)
    .slice(0, MAX_COMPOSER_ATTACHMENT_LABEL_CODE_POINTS_V1).join('').trimEnd();
  return PortableComposerAttachmentV1Schema.parse({
    v: 1,
    instanceId,
    attachment: browserCaptureIdentity,
    key: instanceId,
    value: context,
    presentation: { label, typeLabel, icon: 'globe' },
  });
}
