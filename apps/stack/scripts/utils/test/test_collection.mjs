import { stat } from 'node:fs/promises';
import { resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';

import { collectTestFiles } from './collect_test_files.mjs';
import { isUnitTestFile, resolveStackTestDirs } from './test_paths.mjs';

export const STACK_UNIT_INCLUDE_SUFFIXES = ['.test.mjs'];
export const STACK_UNIT_EXCLUDE_SUFFIXES = ['.integration.test.mjs', '.real.integration.test.mjs'];
export const STACK_INTEGRATION_INCLUDE_SUFFIXES = ['.integration.test.mjs', '.real.integration.test.mjs'];

export async function collectStackUnitTestFilesFromDirs({ scriptsDir, testsDir, collect = collectTestFiles }) {
  const testFiles = [];
  testFiles.push(...(await collect({
    dir: scriptsDir,
    includeSuffixes: STACK_UNIT_INCLUDE_SUFFIXES,
    excludeSuffixes: STACK_UNIT_EXCLUDE_SUFFIXES,
  })));
  testFiles.push(...(await collect({
    dir: testsDir,
    includeSuffixes: STACK_UNIT_INCLUDE_SUFFIXES,
    excludeSuffixes: STACK_UNIT_EXCLUDE_SUFFIXES,
  })));
  return testFiles;
}

export async function collectStackIntegrationTestFilesFromDirs({ scriptsDir, testsDir, collect = collectTestFiles }) {
  const testFiles = [];
  testFiles.push(...(await collect({
    dir: scriptsDir,
    includeSuffixes: STACK_INTEGRATION_INCLUDE_SUFFIXES,
  })));
  testFiles.push(...(await collect({
    dir: testsDir,
    includeSuffixes: STACK_INTEGRATION_INCLUDE_SUFFIXES,
  })));
  return testFiles;
}

function parseStackTestArgs(args) {
  const { values, positionals } = parseArgs({
    args,
    options: { shard: { type: 'string', multiple: true } },
    allowPositionals: true,
  });
  if (!values.shard) return { files: positionals };
  const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(values.shard[0]);
  if (values.shard.length !== 1 || !match) throw new Error('Expected one --shard=PART/TOTAL option');
  const part = Number(match[1]);
  const total = Number(match[2]);
  if (!Number.isSafeInteger(total) || part > total) throw new Error('Expected --shard with 1 <= PART <= TOTAL');
  return { files: positionals, shard: { part, total } };
}

function selectStackTestShard(testFiles, shard) {
  // Round-robin across the deterministic inventory to spread neighboring suites across parts.
  return shard ? testFiles.filter((_, index) => index % shard.total === shard.part - 1) : testFiles;
}

export async function collectStackUnitTestFiles(importMetaUrl, { collect = collectTestFiles, args = [], cwd = process.cwd() } = {}) {
  const { packageRoot, scriptsDir, testsDir } = resolveStackTestDirs(importMetaUrl);
  const { files: selection, shard } = parseStackTestArgs(args);
  let testFiles;
  if (selection.length > 0) {
    testFiles = [];
    for (const file of selection) {
      const path = resolve(cwd, file);
      if (!isUnitTestFile(path) || ![scriptsDir, testsDir].some(dir => path.startsWith(`${resolve(dir)}${sep}`))
        || !(await stat(path)).isFile()) {
        throw new Error(`Not a Stack unit test file: ${file}`);
      }
      if (!testFiles.includes(path)) testFiles.push(path);
    }
  } else {
    testFiles = await collectStackUnitTestFilesFromDirs({ scriptsDir, testsDir, collect });
  }
  return {
    packageRoot,
    scriptsDir,
    testsDir,
    testFiles: selectStackTestShard(testFiles, shard),
  };
}

export async function collectStackIntegrationTestFiles(importMetaUrl, { collect = collectTestFiles, args = [] } = {}) {
  const { packageRoot, scriptsDir, testsDir } = resolveStackTestDirs(importMetaUrl);
  const { files, shard } = parseStackTestArgs(args);
  if (files.length > 0) throw new Error('Stack integration tests accept --shard=PART/TOTAL without file paths');
  const testFiles = await collectStackIntegrationTestFilesFromDirs({ scriptsDir, testsDir, collect });
  return {
    packageRoot,
    scriptsDir,
    testsDir,
    testFiles: selectStackTestShard(testFiles, shard),
  };
}
