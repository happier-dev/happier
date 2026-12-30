import { extname } from 'node:path';

import { isUnsafeSessionMediaMetadataString } from '@happier-dev/protocol/sessions/messages/sessionMediaV1';

const MAX_SAFE_FILE_NAME_LENGTH = 200;

export function sanitizeSessionMediaFileName(value: string, fallback = 'file'): string {
  const raw = String(value ?? '');
  if (isUnsafeSessionMediaMetadataString(raw)) return fallback;
  const base = raw.split(/[/\\]/g).pop() ?? '';
  if (isUnsafeSessionMediaMetadataString(base)) return fallback;
  const trimmed = base.trim() || fallback;
  const safe = trimmed.replace(/[^\w.\- ()]/g, '_');
  const collapsed = safe.replace(/_+/g, '_');
  const finalName = collapsed === '.' || collapsed === '..' ? fallback : collapsed;
  return finalName.length > MAX_SAFE_FILE_NAME_LENGTH
    ? finalName.slice(-MAX_SAFE_FILE_NAME_LENGTH)
    : finalName;
}

export function sanitizeSessionMediaFailureName(value: string | null | undefined, fallback: string): string {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || isUnsafeSessionMediaMetadataString(raw)) return fallback;
  const sanitized = sanitizeSessionMediaFileName(raw, fallback);
  return isUnsafeSessionMediaMetadataString(sanitized) ? fallback : sanitized;
}

export function sanitizeSessionMediaIdentifier(value: string | null | undefined): string | null {
  const raw = typeof value === 'string' ? value.trim() : '';
  if (!raw || raw.length > MAX_SAFE_FILE_NAME_LENGTH || raw.includes('\0')) return null;
  if (isUnsafeSessionMediaMetadataString(raw)) return null;
  return raw;
}

export function withSessionMediaFileExtension(fileName: string, extensionWithDot: string): string {
  const currentExtension = extname(fileName);
  const base = currentExtension ? fileName.slice(0, -currentExtension.length) : fileName;
  return `${base || 'file'}${extensionWithDot}`;
}
