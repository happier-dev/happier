import { execFileSync } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getReleaseNode, getReleaseProduct } from './release-graph.mjs';
import { inspectImmutableReleaseCandidate } from './lib/immutable-release-candidate.mjs';
import { main as verifyCandidateIdentity, resolvePublishedCandidate, validateCandidateManifest } from './verify-release-candidate-identity.mjs';

import { getBinaryPublishProductSpec } from './publishing/product-specs.mjs';

const buildArtifacts = {
  stack: { payload: 'hstack-candidate', signed: 'hstack-signed', stem: 'hstack', evidence: 'hstack' },
  server: { payload: 'server-runtime-native-*', signed: 'server-runtime-signed', stem: 'happier-server', evidence: 'server' },
  runner: { payload: 'runner-candidate' },
  'ui-web': { payload: 'ui-web-candidate' },
};

export async function stageReleaseNode(request, env = process.env) {
  const { product, phase } = getReleaseNode(request.node);
  if (phase !== 'publish' || product === 'cli') throw new Error('[release] expected a product publication node');
  const run = request.dependencies[`${product}:build`].run.id;
  const { sourceSha, version, repository } = request;
  const { payload, signed, stem, evidence } = buildArtifacts[product];
  const destination = `dist/release-assets/${product}`;
  function download(name, directory) {
    const selector = name.includes('*') ? '--pattern' : '--name';
    execFileSync('gh', ['run', 'download', String(run), '--repo', repository, selector, name, '--dir', directory], {
      env, stdio: 'inherit',
    });
  }
  const scratch = await mkdtemp(join(tmpdir(), 'happier-product-build-'));
  try {
    await mkdir(destination, { recursive: true });
    download(`${payload}-${version}-${sourceSha}`, scratch);
    if (product === 'ui-web') {
      const file = `happier-ui-web-v${version}-web-any.tar.gz`;
      const bundle = join(scratch, 'ui-web');
      await copyFile(join(bundle, file), join(destination, file));
      return;
    }
    const nativeDirectories = product === 'server' ? (await readdir(scratch)).map((name) => join(scratch, name)) : [scratch];
    for (const artifact of nativeDirectories) {
      for (const entry of await readdir(artifact)) {
        await copyFile(join(artifact, entry), join(destination, entry));
      }
    }
    if (signed) {
      for (const target of ['darwin-arm64', 'darwin-x64']) {
        const name = `${signed}-${target}-${version}-${sourceSha}`;
        const leaf = join(scratch, target);
        download(name, leaf);
        for (const entry of [`${stem}-v${version}-${target}.tar.gz`, `${target}.${evidence}.json`]) {
          await copyFile(join(leaf, entry), join(destination, entry));
        }
      }
    }
  } finally {
    await rm(scratch, { recursive: true, force: true }).catch((error) => console.error(`[release] temporary build cleanup: ${error.message}`));
  }
}

function downloadRelease(repository, tag, directory, env) {
  execFileSync('gh', ['release', 'download', tag, '--repo', repository, '--dir', directory], {
    env, stdio: 'inherit',
  });
}

export async function executeReleaseNode(request, env = process.env, download = downloadRelease) {
  const { id, product, phase } = getReleaseNode(request.node);
  const { channel } = request;
  const common = ['--channel', channel, '--version', request.version];
  const script = (file, args, extraEnv = {}) => execFileSync(process.execPath, [
    '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs',
    `scripts/pipeline/release/${file}.mjs`, ...args,
  ], { env: { ...env, ...extraEnv }, stdio: 'inherit' });

  if (phase === 'verify') {
    const candidate = await resolvePublishedCandidate({
      version: request.version, sourceSha: request.sourceSha, repository: request.repository, product, channel,
    }, env);
    if (!candidate) throw new Error(`[release] immutable ${product} candidate is missing`);
    const directory = await mkdtemp(join(tmpdir(), 'happier-product-immutable-'));
    try {
      await download(request.repository, candidate.tag, directory, env);
      await verifyCandidateIdentity([
        '--repository', request.repository, '--channel', channel, '--candidate-product', product,
        '--candidate-version', request.version, '--candidate-source-sha', request.sourceSha,
      ], { ...env, GITHUB_TOKEN: env.GITHUB_TOKEN || env.GH_TOKEN });
      const { checksumsName } = await inspectImmutableReleaseCandidate({ directory, sourceTag: candidate.tag });
      script('verify-artifacts', ['--artifacts-dir', directory, '--checksums', join(directory, checksumsName),
        '--public-key', 'apps/website/public/happier-release.pub', '--require-all-artifacts-checksummed',
        '--require-signature', '--skip-smoke']);
      if (product !== 'cli' && product !== 'ui-web') {
        const spec = getBinaryPublishProductSpec(product === 'stack' ? 'hstack' : product);
        const manifest = JSON.parse(await readFile(join(directory, 'latest.json'), 'utf8'));
        const published = manifest.records?.[0];
        validateCandidateManifest(manifest, {
          product: spec.manifestProduct, channel, candidateSourceSha: request.sourceSha,
          candidateBuildRunId: request.dependencies?.[`${product}:build`]?.run?.id ?? published?.build?.workflowRunId,
          publicationRunId: request.dependencies?.[`${product}:publish`]?.run?.id ?? published?.publication?.workflowRunId,
        });
      }
    } finally {
      await rm(directory, { recursive: true, force: true }).catch((error) => console.error(`[release] temporary artifact cleanup: ${error.message}`));
    }
  } else if (phase === 'publish' || phase === 'promote') {
    const publish = phase === 'publish';
    const buildRunId = request.historicalCandidate?.runId ?? request.dependencies?.[`${product}:build`]?.run?.id;
    if (publish && !buildRunId) throw new Error('[release] publication requires exact build provenance');
    script(getReleaseProduct(product).publisher, [
      ...common, '--allow-stable', String(request.environment === 'production'), '--base-version', request.baseVersion,
      '--authorized-sha', request.sourceSha, `--release-message=${request.releaseMessage || ''}`,
      '--phase', publish ? 'publish-immutable' : 'promote-rolling',
      '--run-contracts', 'false', '--check-installers', 'true',
      ...(publish ? [request.historicalCandidate ? '--finalized-artifacts' : '--prepared-artifacts'] : []),
      ...(publish && product !== 'ui-web' ? ['--skip-smoke'] : []),
    ], {
      HAPPIER_EMBEDDED_POLICY_ENV: request.embeddedPolicy,
      HAPPIER_RELEASE_SOURCE_CONTRACTS_RESULT: request.sourceContractsResult,
      HAPPIER_RELEASE_TRUST_ROOTS_RESULT: request.gates.trustRoots,
      ...(buildRunId ? { HAPPIER_CANDIDATE_BUILD_RUN_ID: String(buildRunId) } : {}),
    });
  } else {
    throw new Error(`[release] ${id} requires its native placement job`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const request = JSON.parse(process.env.RELEASE_NODE_REQUEST ?? process.env.CLI_NODE_REQUEST);
  await (process.argv[2] === '--stage' ? stageReleaseNode(request) : executeReleaseNode(request));
}
