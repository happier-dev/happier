import {
  cursorGenerateImageNotificationSchema,
  cursorTaskNotificationSchema,
  type CursorGenerateImageNotification,
  type CursorTaskNotification,
  type SafeParseResult,
} from './schemas.js';

export function parseCursorTaskRequest(
  value: unknown,
): SafeParseResult<CursorTaskNotification> {
  return cursorTaskNotificationSchema.safeParse(value);
}

export function parseCursorGeneratedMedia(
  value: unknown,
): SafeParseResult<CursorGenerateImageNotification> {
  return cursorGenerateImageNotificationSchema.safeParse(value);
}
