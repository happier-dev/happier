import { mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

import { expect, it } from 'vitest';

import { resolveTypeScriptCliInvocation } from '../../../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs';

const repositoryRoot = resolve(import.meta.dirname, '../../../../..');
const fixturePath = join(
  repositoryRoot,
  'packages/protocol/fixtures/jsonSchemaValidation.declarationPortability.ts',
);
/** Compile these files alone. The CLI entry would first build every workspace package. */
function compile(args: readonly string[]) {
  const invocation = resolveTypeScriptCliInvocation({ args, workspaceDir: repositoryRoot, prepareWorkspaceDeclarations: false });
  return spawnSync(invocation.command, [...invocation.argsPrefix, ...args, ...(invocation.argsSuffix ?? []), ...(invocation.compilerThreadArgs ?? [])],
    { cwd: repositoryRoot, encoding: 'utf8', env: { ...process.env, ...invocation.compilerThreadEnv } });
}

it('emits declarations that remain valid for an external NodeNext consumer', async () => {
  const outputDirectory = await mkdtemp(join(tmpdir(), 'happier-protocol-declaration-portability-'));
  try {
    const result = compile([
      join(repositoryRoot, 'packages/protocol/src/auth/tr46.d.ts'),
      fixturePath,
      '--declaration',
      '--emitDeclarationOnly',
      '--declarationMap', 'false',
      '--sourceMap', 'false',
      '--incremental', 'false',
      '--rootDir', join(repositoryRoot, 'packages/protocol'),
      '--outDir', outputDirectory,
      '--pretty', 'false',
      '--module', 'ESNext',
      '--moduleResolution', 'Bundler',
      '--target', 'ES2022',
      '--strict',
      '--skipLibCheck',
      '--types', 'node',
    ]);

    expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0);
    const declaration = await readFile(
      join(outputDirectory, 'fixtures/jsonSchemaValidation.declarationPortability.d.ts'),
      'utf8',
    );
    expect(declaration).toContain('export declare const DeclarationPortableStringSchema');
    expect(declaration).toContain('export declare const DeclarationPortableNestedSchema');
    expect(declaration).toContain('export declare const DeclarationPortableSessionDraftAuthoringFieldsSchema');

    await symlink(
      // Yarn hoists the Protocol's declared consumer dependencies to the repository root.
      join(repositoryRoot, 'node_modules'),
      join(outputDirectory, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    const consumerResult = compile([
      join(outputDirectory, 'fixtures/jsonSchemaValidation.declarationPortability.d.ts'),
      '--noEmit',
      '--pretty', 'false',
      '--module', 'NodeNext',
      '--moduleResolution', 'NodeNext',
      '--target', 'ES2022',
      '--strict',
      '--skipLibCheck', 'false',
      '--types', 'node',
    ]);
    expect(consumerResult.status, `${consumerResult.stdout}\n${consumerResult.stderr}`).toBe(0);
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
}, 60_000);
