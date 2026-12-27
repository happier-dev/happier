/**
 * How an approval for a workspace file change reads to the person deciding it: the effect on a named
 * file in a named checkout ("Write docs/getting-started.md in d-dc-hello-world"), and what will be
 * written as its size. The Action specs keep their technical descriptions for agents and forms.
 */

import { isPosixAbsoluteWorkspacePathV1 } from '../../workspaces/readWorkspacePathSpellingV1.js';
import { phrase } from './approvalPhrase.js';
import type { ApprovalPresentationContext } from './definition.js';

function readRecord(input: unknown): Record<string, unknown> {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {};
}

function readText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

/** Quoting exposes literal whitespace/control bytes without changing the reviewed operand. */
function displayPath(path: string): string {
  return /\s|["\u0000-\u001f\u007f]/u.test(path) ? JSON.stringify(path) : path;
}

/** A backslash separates folders, except under a POSIX root, where it belongs to a name. */
function withSlashes(path: string, rootPath: string): string {
  return isPosixAbsoluteWorkspacePathV1(rootPath) ? path : path.replace(/\\/gu, '/');
}

/** The checkout's own name: the last segment of its root. */
export function checkoutName(rootPath: string | null): string | null {
  if (!rootPath) return null;
  const name = withSlashes(rootPath, rootPath).split('/').filter(Boolean).at(-1);
  return name ? displayPath(name) : null;
}

/** A path as the checkout names it: relative to the root when it is under it. */
export function describeWorkspaceRelativePath(rootPath: string | null, path: string | null): string | null {
  if (!path) return null;
  if (!rootPath) return displayPath(path);
  const normalized = withSlashes(path, rootPath);
  const rootNormalized = withSlashes(rootPath, rootPath).replace(/\/+$/u, '');
  if (normalized === rootNormalized) return '.';
  return displayPath(normalized.startsWith(`${rootNormalized}/`) ? normalized.slice(rootNormalized.length + 1) : path);
}

/**
 * What a summary calls the path it acts on, and where. The checkout folder itself reads by its own
 * name ("Write mqa2-checkout"), never as a lone "." inside the sentence, and is not "in" itself.
 */
function summaryTarget(rootPath: string | null, path: string | null): Readonly<{ path: string; checkout: string | null }> | null {
  const relative = describeWorkspaceRelativePath(rootPath, path);
  if (!relative) return null;
  const checkout = checkoutName(rootPath);
  return relative === '.' && checkout
    ? { path: checkout, checkout: null }
    : { path: relative, checkout };
}

/** A byte count in words: "12 bytes", "3.4 KB". */
export function describeByteSize(bytes: number): string {
  return formatByteSize(bytes, undefined);
}

function formatByteSize(bytes: number, context: ApprovalPresentationContext | undefined): string {
  if (bytes < 1024) {
    return bytes === 1
      ? phrase(context, '{count} byte', { count: bytes })
      : phrase(context, '{count} bytes', { count: bytes });
  }
  let value = bytes / 1024;
  let unit = 0;
  // Two size steps take KB through MB to GB, the largest display unit.
  while (value >= 1024 && unit < 2) {
    value /= 1024;
    unit += 1;
  }
  const size = value >= 10 ? Math.round(value) : Math.round(value * 10) / 10;
  if (unit === 0) return phrase(context, '{size} KB', { size });
  if (unit === 1) return phrase(context, '{size} MB', { size });
  return phrase(context, '{size} GB', { size });
}

/** The decoded size of base64 content, in words: "Empty file", "12 bytes", "3.4 KB". */
export function describeBase64ContentSize(content: unknown, context?: ApprovalPresentationContext): string | null {
  if (typeof content !== 'string') return null;
  const compact = content.replace(/\s+/gu, '');
  if (!compact) return phrase(context, 'Empty file');
  const padding = compact.endsWith('==') ? 2 : compact.endsWith('=') ? 1 : 0;
  return formatByteSize(Math.max(0, Math.floor((compact.length * 3) / 4) - padding), context);
}

export function describeWriteFileApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string | null {
  const value = readRecord(input);
  const target = summaryTarget(readText(value.rootPath), readText(value.path));
  if (!target) return null;
  const { path, checkout } = target;
  if (readText(value.expectedHash)) {
    return checkout
      ? phrase(context, 'Save changes to {path} in {checkout}', { path, checkout })
      : phrase(context, 'Save changes to {path}', { path });
  }
  return checkout
    ? phrase(context, 'Write {path} in {checkout}', { path, checkout })
    : phrase(context, 'Write {path}', { path });
}

/** The reviewed operands of a write: the checkout, the file as the checkout names it, and the content's size. */
export function projectWriteFileApprovalInput(input: unknown, context?: ApprovalPresentationContext): unknown {
  const value = readRecord(input);
  const root = readText(value.rootPath);
  return {
    ...value,
    path: describeWorkspaceRelativePath(root, readText(value.path)) ?? value.path,
    content: describeBase64ContentSize(value.content, context) ?? value.content,
  };
}

export function describeCreateDirectoryApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string | null {
  const value = readRecord(input);
  const target = summaryTarget(readText(value.rootPath), readText(value.path));
  if (!target) return null;
  const { path, checkout } = target;
  return checkout
    ? phrase(context, 'Create the folder {path} in {checkout}', { path, checkout })
    : phrase(context, 'Create the folder {path}', { path });
}

export function describeRenameApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string | null {
  const value = readRecord(input);
  const root = readText(value.rootPath);
  const from = describeWorkspaceRelativePath(root, readText(value.from));
  const to = describeWorkspaceRelativePath(root, readText(value.to));
  if (!from || !to) return null;
  const checkout = checkoutName(root);
  return checkout
    ? phrase(context, 'Rename {from} to {to} in {checkout}', { from, to, checkout })
    : phrase(context, 'Rename {from} to {to}', { from, to });
}

export function describeDeleteApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string | null {
  const value = readRecord(input);
  const target = summaryTarget(readText(value.rootPath), readText(value.path));
  if (!target) return null;
  const { path, checkout } = target;
  if (value.recursive === true) {
    return checkout
      ? phrase(context, 'Delete {path} and everything in it from {checkout}', { path, checkout })
      : phrase(context, 'Delete {path} and everything in it', { path });
  }
  return checkout
    ? phrase(context, 'Delete {path} from {checkout}', { path, checkout })
    : phrase(context, 'Delete {path}', { path });
}

/** The file an upload adds, its size, and the checkout it lands in ("Upload docs/a.txt (4 bytes) to repo"). */
export function describeUploadApprovalSummary(input: unknown, context?: ApprovalPresentationContext): string | null {
  const value = readRecord(input);
  const target = summaryTarget(readText(value.rootPath), readText(value.path));
  if (!target) return null;
  const { path, checkout } = target;
  const bytes = readRecord(value.source).sizeBytes;
  const size = typeof bytes === 'number' && Number.isFinite(bytes) && bytes >= 0
    ? formatByteSize(bytes, context)
    : null;
  if (value.overwrite === true) {
    if (size !== null) {
      return checkout
        ? phrase(context, 'Upload and replace {path} ({size}) to {checkout}', { path, size, checkout })
        : phrase(context, 'Upload and replace {path} ({size})', { path, size });
    }
    return checkout
      ? phrase(context, 'Upload and replace {path} to {checkout}', { path, checkout })
      : phrase(context, 'Upload and replace {path}', { path });
  }
  if (size !== null) {
    return checkout
      ? phrase(context, 'Upload {path} ({size}) to {checkout}', { path, size, checkout })
      : phrase(context, 'Upload {path} ({size})', { path, size });
  }
  return checkout
    ? phrase(context, 'Upload {path} to {checkout}', { path, checkout })
    : phrase(context, 'Upload {path}', { path });
}
