import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const BrowserRecordingCaptureKindV1Schema = lazyZodSchema(() => z.enum([
  'cdpScreencast',
  'webContentsCapture',
  'nativeViewCapture',
  'streamFrameCapture',
  'mediaRecorder',
  'unavailable',
]));
export type BrowserRecordingCaptureKindV1 = z.infer<typeof BrowserRecordingCaptureKindV1Schema>;

export const BrowserRecordingRetentionClassV1Schema = lazyZodSchema(() => z.enum([
  'preSend',
  'attached',
  'clearOnClose',
  'clearOnSend',
  'diagnosticsOnly',
]));
export type BrowserRecordingRetentionClassV1 = z.infer<typeof BrowserRecordingRetentionClassV1Schema>;
