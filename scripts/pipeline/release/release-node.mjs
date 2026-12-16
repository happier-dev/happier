import { execFileSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { getReleaseNode } from './release-graph.mjs';
import { inspectImmutableReleaseCandidate } from './lib/immutable-release-candidate.mjs';
import { resolvePublishedCandidate } from './verify-release-candidate-identity.mjs';

export async function executeReleaseNode(request, env = process.env) {
  const { id } = getReleaseNode(request.node);
  const { channel } = request;
  const common = ['--channel', channel, '--version', request.version];
  const script = (file, args, extraEnv = {}) => execFileSync(process.execPath, [
    '--conditions=happier-source', '--import', './packages/cli-common/registerSourceRuntime.mjs',
    `scripts/pipeline/release/${file}.mjs`, ...args,
  ], { env: { ...env, ...extraEnv }, stdio: 'inherit' });

  if (id === 'cli:verify') {
    const candidate = await resolvePublishedCandidate({
      version: request.version, sourceSha: request.sourceSha, repository: request.repository, product: 'cli', channel,
    }, env);
    if (!candidate) throw new Error('[release] immutable CLI candidate is missing');
    const directory = await mkdtemp(join(tmpdir(), 'happier-cli-immutable-'));
    try {
      execFileSync('gh', ['release', 'download', candidate.tag, '--repo', request.repository, '--dir', directory], {
        env, stdio: 'inherit',
      });
      const { checksumsName } = await inspectImmutableReleaseCandidate({ directory, sourceTag: candidate.tag });
      script('verify-artifacts', ['--artifacts-dir', directory, '--checksums', join(directory, checksumsName),
        '--public-key', 'apps/website/public/happier-release.pub', '--require-all-artifacts-checksummed',
        '--require-signature', '--skip-smoke']);
    } finally {
      await rm(directory, { recursive: true, force: true }).catch((error) => console.error(`[release] temporary artifact cleanup: ${error.message}`));
    }
  } else if (id === 'cli:publish' || id === 'cli:promote') {
    const publish = id === 'cli:publish';
    const buildRunId = request.historicalCandidate?.runId ?? request.dependencies?.['cli:build']?.run?.id;
    if (publish && !buildRunId) throw new Error('[release] CLI publication requires exact build provenance');
    script('publish-cli-binaries', [
      ...common, '--allow-stable', String(request.environment === 'production'), '--base-version', request.baseVersion,
      '--authorized-sha', request.sourceSha, `--release-message=${request.releaseMessage || ''}`,
      '--phase', publish ? 'publish-immutable' : 'promote-rolling',
      '--run-contracts', 'false', '--check-installers', 'true',
      ...(publish ? [request.historicalCandidate ? '--finalized-artifacts' : '--prepared-artifacts', '--skip-smoke'] : []),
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
  await executeReleaseNode(JSON.parse(process.env.CLI_NODE_REQUEST));
}
