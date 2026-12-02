// @ts-check

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';
import { versionedComponents } from './component-registry.mjs';
import { resolveRemoteReleasePlanningRefs } from './lib/release-planning-remote-refs.mjs';
import { normalizeRollingBaseVersion } from './lib/rolling-version-allocation.mjs';

/**
 * Stable web versions are fixed by the exact source manifest. Preview/dev versions
 * are allocated by the hosted run and have no exact version before dispatch.
 * Existing admitted resume versions pass through without another decision.
 * @param {{ repoRoot: string; sourceSha: string; environment: string; selected: boolean; resumeVersion?: string }} input
 */
export function resolveUiWebCandidate(input) {
  if (input.resumeVersion) return { reuseVersion: input.resumeVersion };
  if (!input.selected || !['production', 'preview-and-production'].includes(input.environment)) return { reuseVersion: '' };
  const git = (args) => execFileSync('git', args, {
    cwd: input.repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  // The planner may have resolved a remote branch absent from the local object
  // store. Fetch only its immutable object, without moving any local ref.
  try { git(['cat-file', '-e', `${input.sourceSha}^{commit}`]); }
  catch { git(['fetch', '--no-tags', 'origin', input.sourceSha]); }
  const version = JSON.parse(git(['show', `${input.sourceSha}:apps/ui/package.json`])).version;
  if (typeof version !== 'string' || normalizeRollingBaseVersion(version) !== version) {
    throw new Error('Candidate UI package version must be exact canonical base semver.');
  }
  const sourceTag = `${versionedComponents.app.baselineTagPrefix}${version}`;
  const { tags } = resolveRemoteReleasePlanningRefs({ repoRoot: input.repoRoot, branchNames: [], tagPrefixes: [sourceTag] });
  const existingSha = tags[sourceTag];
  if (existingSha && existingSha !== input.sourceSha) {
    throw new Error(`UI_WEB_VERSION_SOURCE_CONFLICT: ${sourceTag} already exists at ${existingSha}; selected candidate is ${input.sourceSha}. Choose a new UI version before dispatch.`);
  }
  return { reuseVersion: existingSha ? version : '' };
}

function main() {
  const { values } = parseArgs({ options: {
    environment: { type: 'string' }, 'web-selected': { type: 'string' },
    'source-sha': { type: 'string' }, 'repo-root': { type: 'string', default: '.' },
    'resume-version': { type: 'string', default: '' }, 'github-output': { type: 'string' },
  } });
  if (!/^[0-9a-f]{40}$/u.test(values['source-sha'] ?? '')) {
    throw new Error('--source-sha must be a full lowercase Git commit SHA.');
  }
  const result = resolveUiWebCandidate({ repoRoot: resolve(values['repo-root']),
    sourceSha: values['source-sha'] ?? '', environment: values.environment ?? '',
    selected: values['web-selected'] === 'true', resumeVersion: values['resume-version'] });
  if (values['github-output']) appendFileSync(values['github-output'], `reuse_version=${result.reuseVersion}\n`);
  else process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try { main(); } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
