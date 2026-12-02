import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { basename, join, relative } from 'node:path';

import type { InventoryFile } from './migrationTypes.ts';

const DEFAULT_IGNORED_DIRS = new Set([
  '.git',
  '.expo',
  '.next',
  '.project',
  '.turbo',
  'android',
  'build',
  'coverage',
  'dist',
  'generated',
  'ios',
  'node_modules',
  'out',
  'package-dist',
  'temp',
  'tmp',
]);
const TEMPORARY_ARTIFACT_DIRECTORY_PATTERN = /^\.(?:backup|dist|restore|tmp)(?:[.-].*)?$/;
const REPOSITORY_GENERATED_ARTIFACT_DIRECTORY_PATTERNS = [
  /(?:^|\/)\.runner-snapshots$/,
  /^apps\/cli\/dist\.probe\.manual$/,
  /^apps\/cli\/\.g3-real-child-[^/]*$/,
  /^apps\/ui\/dist-dperf$/,
];

export interface CollectFileInventoryOptions {
  rootDir?: string;
  searchRoots?: readonly string[];
  include: RegExp;
  ignoreDirectory?: (relativePath: string) => boolean;
}

function normalizePath(filePath: string): string {
  return filePath.split('\\').join('/');
}

function walk(rootDir: string, absoluteDir: string, options: CollectFileInventoryOptions, output: InventoryFile[]): void {
  for (const entry of readdirSync(absoluteDir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      const absoluteEntryPath = join(absoluteDir, entry.name);
      const ignored = options.ignoreDirectory
        ? options.ignoreDirectory(normalizePath(relative(rootDir, absoluteEntryPath)))
        : shouldIgnoreDirectory(rootDir, absoluteEntryPath, entry.name);
      if (!ignored) {
        walk(rootDir, absoluteEntryPath, options, output);
      }
      continue;
    }

    if (!entry.isFile() || !options.include.test(entry.name)) {
      continue;
    }

    const absolutePath = join(absoluteDir, entry.name);
    output.push({
      filePath: normalizePath(relative(rootDir, absolutePath)),
      content: readFileSync(absolutePath, 'utf8'),
    });
  }
}

function shouldIgnoreDirectory(
  rootDir: string,
  absoluteDirectoryPath: string,
  directoryName: string,
): boolean {
  if (
    DEFAULT_IGNORED_DIRS.has(directoryName)
    || TEMPORARY_ARTIFACT_DIRECTORY_PATTERN.test(directoryName)
  ) {
    return true;
  }

  const repositoryRelativePath = normalizePath(relative(rootDir, absoluteDirectoryPath));
  return REPOSITORY_GENERATED_ARTIFACT_DIRECTORY_PATTERNS.some((pattern) => (
    pattern.test(repositoryRelativePath)
  ));
}

export function collectFileInventory(options: CollectFileInventoryOptions): InventoryFile[] {
  const rootDir = options.rootDir ?? process.cwd();
  const searchRoots = options.searchRoots ?? ['apps', 'packages', 'scripts'];
  const output: InventoryFile[] = [];

  for (const searchRoot of searchRoots) {
    const absoluteRoot = join(rootDir, searchRoot);
    const root = lstatSync(absoluteRoot, { throwIfNoEntry: false });
    if (root?.isDirectory()) {
      walk(rootDir, absoluteRoot, options, output);
    } else if (root?.isFile() && options.include.test(basename(absoluteRoot))) {
      output.push({
        filePath: normalizePath(relative(rootDir, absoluteRoot)),
        content: readFileSync(absoluteRoot, 'utf8'),
      });
    }
  }

  return output.sort((left, right) => left.filePath.localeCompare(right.filePath));
}
