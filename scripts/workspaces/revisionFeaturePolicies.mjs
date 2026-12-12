import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { EMBEDDED_FEATURE_POLICIES_OUTPUT } from '../../packages/protocol/scripts/generate-embedded-feature-policies.mjs';

export { EMBEDDED_FEATURE_POLICIES_OUTPUT };
export const FEATURE_POLICY_GENERATOR = 'packages/protocol/scripts/generate-embedded-feature-policies.mjs';
export const REVISION_FEATURE_POLICY_INPUTS = [
  FEATURE_POLICY_GENERATOR,
  '.github/feature-policy/preview.json',
  '.github/feature-policy/production.json',
];

/** Render the compiler input with the generator and policies of the selected Git tree. */
export async function prepareRevisionPolicy({ read, paths, env }) {
  if (!paths.has(FEATURE_POLICY_GENERATOR)) return null;
  const dir = await mkdtemp(join(tmpdir(), 'happier-revision-policy-'));
  try {
    for (const path of REVISION_FEATURE_POLICY_INPUTS) {
      if (!paths.has(path)) continue;
      const target = join(dir, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, await read(path));
    }
    const { writeEmbeddedFeaturePolicies } = await import(pathToFileURL(join(dir, FEATURE_POLICY_GENERATOR)).href);
    const { outPath } = await writeEmbeddedFeaturePolicies({ repoRoot: dir, env });
    return await readFile(outPath);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
