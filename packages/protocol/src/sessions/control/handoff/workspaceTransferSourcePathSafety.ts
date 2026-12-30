import { isPosixAbsoluteWorkspacePathV1, readWorkspacePathSpellingV1 } from '../../../workspaces/readWorkspacePathSpellingV1.js';

export type SessionHandoffWorkspaceTransferPathSafetyReasonCode =
  | 'missing_source_path'
  | 'path_is_not_absolute'
  | 'path_is_filesystem_root'
  | 'path_is_home_directory';

export type SessionHandoffWorkspaceTransferPathSafety = Readonly<
  | {
      allowed: true;
      reasonCode: null;
    }
  | {
      allowed: false;
      reasonCode: SessionHandoffWorkspaceTransferPathSafetyReasonCode;
    }
>;

function normalizePath(value: unknown): string {
  const trimmed = trimPathInput(value);
  if (!trimmed) return '';
  const withForwardSlashes = withForwardSeparators(trimmed);
  const normalizedDrivePrefix = /^[A-Z]:/.test(withForwardSlashes)
    ? `${withForwardSlashes.charAt(0).toLowerCase()}${withForwardSlashes.slice(1)}`
    : withForwardSlashes;
  if (normalizedDrivePrefix === '/') return normalizedDrivePrefix;
  if (/^[a-z]:\/?$/.test(normalizedDrivePrefix)) {
    return normalizedDrivePrefix.endsWith('/') ? normalizedDrivePrefix : `${normalizedDrivePrefix}/`;
  }
  if (/^\/\/[^/]+\/[^/]+\/?$/.test(normalizedDrivePrefix)) {
    return normalizedDrivePrefix.endsWith('/') ? normalizedDrivePrefix.slice(0, -1) : normalizedDrivePrefix;
  }
  return canonicalizePath(normalizedDrivePrefix.replace(/\/+$/, ''));
}

function canonicalizePath(path: string): string {
  if (!path) return '';

  const uncMatch = path.match(/^(\/\/[^/]+\/[^/]+)(?:\/(.*))?$/);
  if (uncMatch) {
    return joinCanonicalPath(uncMatch[1], uncMatch[2] ?? '', true);
  }

  const driveMatch = path.match(/^([a-z]:\/)(.*)$/);
  if (driveMatch) {
    return joinCanonicalPath(driveMatch[1], driveMatch[2], true);
  }

  if (path.startsWith('/')) {
    return joinCanonicalPath('/', path.slice(1), true);
  }

  return joinCanonicalPath('', path, false);
}

function joinCanonicalPath(root: string, remainder: string, absolute: boolean): string {
  const segments: string[] = [];
  for (const segment of remainder.split('/')) {
    if (!segment || segment === '.') continue;
    if (segment === '..') {
      if (segments.length > 0 && segments[segments.length - 1] !== '..') {
        segments.pop();
        continue;
      }
      if (!absolute) {
        segments.push('..');
      }
      continue;
    }
    segments.push(segment);
  }

  if (segments.length === 0) {
    return root;
  }

  if (!root) {
    return segments.join('/');
  }

  if (root === '/') {
    return `/${segments.join('/')}`;
  }
  return root.endsWith('/')
    ? `${root}${segments.join('/')}`
    : `${root}/${segments.join('/')}`;
}

function isFilesystemRoot(path: string): boolean {
  if (!path) return false;
  if (path === '/') return true;
  if (/^[a-z]:\/$/.test(path)) return true;
  return /^\/\/[^/]+\/[^/]+$/.test(path);
}

function isHomeDirectoryShorthand(path: string): boolean {
  return path === '~';
}

function trimPathInput(value: unknown): string {
  return readWorkspacePathSpellingV1(value) ?? '';
}

/** A backslash separates folders only outside a POSIX absolute path, where it is part of a name. */
function withForwardSeparators(path: string): string {
  return isPosixAbsoluteWorkspacePathV1(path) ? path : path.replace(/\\/g, '/');
}

function isAbsolutePathInput(value: string): boolean {
  if (!value) return false;
  if (value.startsWith('/')) {
    return true;
  }
  if (/^[a-zA-Z]:[\\/]/.test(value)) {
    return true;
  }
  return /^(\\\\|\/\/)[^\\/]+[\\/][^\\/]+(?:[\\/].*)?$/.test(value);
}

/**
 * Canonical validator/normalizer for machine-owned workspace roots carried by
 * session handoff state. The result preserves the originating platform's path
 * syntax because another machine must treat it as opaque until the owning
 * machine maps it through its local path normalizer.
 */
export function normalizeSessionHandoffWorkspaceRootPath(value: unknown): string | null {
  const rawPath = trimPathInput(value);
  if (!rawPath || rawPath.includes('\0') || !isAbsolutePathInput(rawPath)) {
    return null;
  }

  const slashNormalizedInput = withForwardSeparators(rawPath);
  if (slashNormalizedInput.split('/').some((segment) => segment === '..')) {
    return null;
  }

  const normalizedPath = normalizePath(rawPath);
  if (!normalizedPath || isFilesystemRoot(normalizedPath)) {
    return null;
  }

  const driveMatch = rawPath.match(/^([A-Za-z]:)([\\/])/);
  if (driveMatch) {
    const separator = driveMatch[2];
    const remainder = normalizedPath.slice(3).replace(/\//g, separator);
    return `${driveMatch[1]}${separator}${remainder}`;
  }

  if (rawPath.startsWith('\\\\') || rawPath.startsWith('//')) {
    const separator = rawPath.startsWith('\\\\') ? '\\' : '/';
    return normalizedPath.replace(/\//g, separator);
  }

  return normalizedPath;
}

export function evaluateSessionHandoffWorkspaceTransferSourcePathSafety(params: Readonly<{
  sourcePath: unknown;
  sourceHomeDir?: unknown;
  fallbackSourceHomeDir?: unknown;
}>): SessionHandoffWorkspaceTransferPathSafety {
  const rawSourcePath = trimPathInput(params.sourcePath);
  const sourcePath = normalizePath(rawSourcePath);
  if (!sourcePath) {
    return {
      allowed: false,
      reasonCode: 'missing_source_path',
    };
  }
  if (isHomeDirectoryShorthand(sourcePath)) {
    return {
      allowed: false,
      reasonCode: 'path_is_home_directory',
    };
  }
  if (!isAbsolutePathInput(rawSourcePath)) {
    return {
      allowed: false,
      reasonCode: 'path_is_not_absolute',
    };
  }
  if (isFilesystemRoot(sourcePath)) {
    return {
      allowed: false,
      reasonCode: 'path_is_filesystem_root',
    };
  }

  const sourceHomeDir = normalizePath(params.sourceHomeDir) || normalizePath(params.fallbackSourceHomeDir);
  if (sourceHomeDir && sourcePath === sourceHomeDir) {
    return {
      allowed: false,
      reasonCode: 'path_is_home_directory',
    };
  }

  return {
    allowed: true,
    reasonCode: null,
  };
}

function trimTrailingSeparators(path: string): string {
    const spelling = readWorkspacePathSpellingV1(path) ?? '';
    return spelling.replace(isPosixAbsoluteWorkspacePathV1(spelling) ? /\/+$/ : /[\\/]+$/, '');
}

/** A backslash separates folders only outside a POSIX root, where it is part of a name. */
function normalizeSeparators(path: string, posix = isPosixAbsoluteWorkspacePathV1(path)): string {
    return path.replace(posix ? /\/+/g : /[\\/]+/g, '/');
}

function isWindowsAbsolutePath(path: string): boolean {
    return /^[a-zA-Z]:[\\/]/.test(path) || /^[\\/]{2}/.test(path);
}

export function normalizeSessionHandoffPathForComparison(path: string): string {
    const normalizedPath = normalizeSeparators(trimTrailingSeparators(path));
    return isWindowsAbsolutePath(path)
        ? normalizedPath.toLowerCase()
        : normalizedPath;
}

/**
 * Returns the remainder of `path` relative to `basePath` when `path` is `basePath`
 * itself (`''`) or nested within it, otherwise `null`. Windows-safe: drive-letter /
 * absolute Windows paths are case-folded, trailing separators trimmed, mixed `\`/`/`
 * normalized, and sibling-prefix collisions (`C:\Users\alice` vs `C:\Users\alice2`)
 * are rejected. This is the canonical containment owner — do not hand-roll a second
 * normalizer for path containment.
 */
export function getPathRemainderWithinBase(path: string, basePath: string): string | null {
    const displayPath = normalizeSeparators(trimTrailingSeparators(path));
    const displayBasePath = normalizeSeparators(trimTrailingSeparators(basePath));
    const normalizedBasePath = normalizeSessionHandoffPathForComparison(basePath);
    const normalizedPath = normalizeSessionHandoffPathForComparison(path);

    if (normalizedPath === normalizedBasePath) {
        return '';
    }
    if (!normalizedPath.startsWith(normalizedBasePath)) {
        return null;
    }

    const remainder = displayPath.slice(displayBasePath.length);
    if (!remainder.startsWith('/')) {
        return null;
    }

    return remainder.replace(/^\/+/, '');
}

export function resolveSessionHandoffWorkspaceSessionPath(input: Readonly<{
    targetRoot: string;
    sessionRelativeCwd: string;
}>): string {
    const targetRoot = trimTrailingSeparators(input.targetRoot);
    const posix = isPosixAbsoluteWorkspacePathV1(targetRoot);
    const spelling = posix ? input.sessionRelativeCwd : input.sessionRelativeCwd.trim();
    const relativeCwd = normalizeSeparators(spelling, posix).replace(/^\.\/+/, '');
    if (!targetRoot || relativeCwd.startsWith('/') || isWindowsAbsolutePath(relativeCwd)) {
        throw new Error('Workspace session path is not contained by its target repository root');
    }
    const segments = relativeCwd.split('/').filter((segment) => segment.length > 0 && segment !== '.');
    if (segments.some((segment) => segment === '..')) {
        throw new Error('Workspace session path is not contained by its target repository root');
    }
    if (segments.length === 0) return targetRoot;
    const separator = isWindowsAbsolutePath(targetRoot) ? '\\' : '/';
    return `${targetRoot}${separator}${segments.join(separator)}`;
}
