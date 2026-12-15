import { spawnSync } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { execYarn } from '../../../scripts/workspaces/execYarnCommand.mjs';
import { formatProblems, runContentChecks } from './checkContent.mjs';
import { renderRedirects } from './generateRedirects.mjs';
import { relocateMdxSources } from './exportMdxSources.mjs';

const require = createRequire(import.meta.url);
const defaultPackageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export function resolveNextCliPath() {
  return require.resolve('next/dist/bin/next');
}

export async function runDocsBuild({
  packageRoot = defaultPackageRoot,
  env = process.env,
  processExecPath = process.execPath,
  execYarnImpl = execYarn,
  resolveNextCliPathImpl = resolveNextCliPath,
  spawnSyncImpl = spawnSync,
  runContentChecksImpl = runContentChecks,
  renderRedirectsImpl = renderRedirects,
  writeFileImpl = writeFile,
  relocateMdxSourcesImpl = relocateMdxSources,
} = {}) {
  // The browser bundle is the only place this public project key can be
  // injected. Cloudflare receives the already-built out/ directory, so a
  // Worker variable cannot repair a build that omitted it. An explicitly empty
  // value remains the deliberate escape hatch for forks and blind builds.
  if (env.NEXT_PUBLIC_POSTHOG_KEY === undefined) {
    throw new Error(
      'NEXT_PUBLIC_POSTHOG_KEY is not set. Set the POSTHOG_API_KEY repository variable PROMOTE — Docs passes in, ' +
      'or export NEXT_PUBLIC_POSTHOG_KEY="" to build an intentionally blind bundle.',
    );
  }

  // Before anything expensive: a broken internal link and a renamed UI label
  // both build perfectly green and both mislead every reader who hits them.
  // Failing here is the only place either becomes visible.
  const contentProblems = await runContentChecksImpl();
  const problemCount =
    contentProblems.links.length + contentProblems.labels.length + (contentProblems.generated?.length ?? 0);
  if (problemCount > 0) {
    throw new Error(
      `Docs content checks failed with ${problemCount} problem${problemCount === 1 ? '' : 's'}:\n${formatProblems(contentProblems)}`,
    );
  }

  // public/_redirects has to exist BEFORE `next build`, because the export
  // copies public/ into out/ as part of the build. Generating it after would
  // produce an out/ with 160 dead URLs and no sign anything was wrong.
  //
  // It is regenerated every build rather than committed-and-trusted: the source
  // of truth is redirects.mjs, and a stale generated file is invisible — the
  // build is green either way and only old URLs pay for the drift.
  await writeFileImpl(
    resolve(packageRoot, 'public', '_redirects'),
    renderRedirectsImpl(),
    'utf8',
  );

  execYarnImpl(['-s', 'types:check'], {
    cwd: packageRoot,
    stdio: 'inherit',
  });

  const result = spawnSyncImpl(
    processExecPath,
    [resolveNextCliPathImpl(), 'build', '--webpack'],
    {
      cwd: packageRoot,
      env,
      stdio: 'inherit',
    },
  );
  if (result.error) throw result.error;
  if ((result.status ?? 1) !== 0) {
    throw new Error(`Next build failed with code ${result.status ?? 'unknown'}`);
  }

  // AFTER the export, because it rearranges what the export produced: the
  // Markdown sources move from the route's staging path to the URLs they are
  // served at, so `<page>.mdx` is a static asset rather than a Worker rewrite.
  await relocateMdxSourcesImpl({ outDir: resolve(packageRoot, 'out') });
}

const isEntrypoint = process.argv[1]
  ? resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;

if (isEntrypoint) {
  await runDocsBuild();
}
