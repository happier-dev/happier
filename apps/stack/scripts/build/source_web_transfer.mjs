import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { adoptReusableSourceBundle, publishSourceBundleCandidate, withSourceBundlePublication } from './build_source_runtime.mjs';
import { readReusableSourceWebUi, sourceWebRevisionCandidateKey } from './build_source_web_ui.mjs';
import { sourceRevisionKey } from './source_revision.mjs';
import { runRuntimeArchiveCommand } from '../utils/dev_targets/runtime_artifact_transfer.mjs';
import { removeOwnedDirectorySync } from '../utils/fs/fs.mjs';

// Transport never decides whether static bytes are reusable. The source-web
// reader verifies revision/alias, payload health and every published asset hash.
export async function hasSourceWebPublication({ repoDir, stackBaseDir, revision, env = process.env, signal }) {
  return Boolean(await adoptReusableSourceBundle({ bundleRoot: join(dirname(stackBaseDir), 'source-bundles'),
    candidateKey: sourceWebRevisionCandidateKey({ repoDir, revisionKey: sourceRevisionKey(revision) }),
    component: 'web', env, signal,
    verify: input => readReusableSourceWebUi({ ...input, repoDir, revision, env }),
    publish: async () => true }));
}

export async function packSourceWebPublication({ repoDir, stackBaseDir, revision, archivePath, env = process.env, signal }) {
  const bundleRoot = join(dirname(stackBaseDir), 'source-bundles');
  const candidateKey = sourceWebRevisionCandidateKey({ repoDir, revisionKey: sourceRevisionKey(revision) });
  let candidate;
  return Boolean(await adoptReusableSourceBundle({ bundleRoot, candidateKey, component: 'web', env, signal,
    verify: async input => {
      candidate = input.candidate;
      return await readReusableSourceWebUi({ ...input, repoDir, revision, env });
    },
    publish: async ({ outputDir }) => {
      const metadata = await mkdtemp(join(dirname(archivePath), '.web-transfer-'));
      try {
        await writeFile(join(metadata, 'candidate.json'), JSON.stringify(candidate));
        await runRuntimeArchiveCommand(['-cf', archivePath, '-C', metadata, 'candidate.json',
          '-C', outputDir, 'source-bundle.json', 'web'], { env });
        return true;
      } finally { await rm(metadata, { recursive: true, force: true }); }
    } }));
}

export async function importSourceWebPublication({ repoDir, stackBaseDir, revision, archivePath, env = process.env, signal }) {
  const bundleRoot = join(dirname(stackBaseDir), 'source-bundles');
  await mkdir(bundleRoot, { recursive: true });
  const outputDir = await mkdtemp(join(bundleRoot, 'web-import-'));
  let published = false;
  try {
    await runRuntimeArchiveCommand(['-xf', archivePath, '-C', outputDir], { env });
    const record = JSON.parse(await readFile(join(outputDir, 'source-bundle.json'), 'utf8'));
    const candidate = JSON.parse(await readFile(join(outputDir, 'candidate.json'), 'utf8'));
    const reusable = await readReusableSourceWebUi({ repoDir, outputDir, record, candidate, revision, env });
    if (!reusable) {
      console.error('[source-ui] transferred publication verification failed (revision, health or asset digest); using local export');
      return false;
    }
    // A revision's completed static files have no dependency on either host's
    // installation or absolute source paths. Keep the existing record format.
    const { dependencyPublication, ...staticRecord } = record;
    staticRecord.uiDir = reusable.built.uiDir;
    await rm(join(outputDir, 'candidate.json'));
    await withSourceBundlePublication({ stackBaseDir, repoDir, outputDir, record: staticRecord, env, signal }, () =>
      publishSourceBundleCandidate({ bundleRoot, outputDir, record: staticRecord,
        candidateKey: sourceWebRevisionCandidateKey({ repoDir, revisionKey: sourceRevisionKey(revision) }),
        ...(candidate.alias ? { alias: candidate.alias } : {}) }));
    published = true;
    return true;
  } finally {
    if (!published) removeOwnedDirectorySync(outputDir);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [operation, input] = process.argv.slice(2);
  const options = { ...JSON.parse(input), signal: new AbortController().signal };
  if (!['has', 'pack', 'import', 'remove'].includes(operation)) throw new Error('invalid source-web transfer operation');
  const ok = operation === 'remove' ? await rm(options.archivePath, { force: true }).then(() => true)
    : await (operation === 'has' ? hasSourceWebPublication : operation === 'pack' ? packSourceWebPublication : importSourceWebPublication)(options);
  console.log(`HSTACK_SOURCE_WEB_TRANSFER ${JSON.stringify({ ok })}`);
}
