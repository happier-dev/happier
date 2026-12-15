// @ts-check

import { resolveDeployPlan } from './compute-deploy-plan.mjs';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { releaseTargets, versionedComponents } from './component-registry.mjs';
import { shouldPublishUiWeb } from './lib/ui-release-selection.mjs';
import { computeChangedComponents } from './compute-changed-components.mjs';
import { computeVersionedComponentChanges } from './compute-versioned-component-changes.mjs';
import { resolveRemoteReleasePlanningRefs } from './lib/release-planning-remote-refs.mjs';
import { resolveUiWebCandidate } from './resolve-ui-web-candidate.mjs';

export const MATERIALIZED_RELEASE_BUMP_ADMISSION_MESSAGE =
  'Materialize and commit changelog and version updates, then rerun with --bump none.';

function fail(message) {
  console.error(message);
  process.exit(1);
}

/**
 * @param {string} value
 * @returns {string[]}
 */
function parseCsvList(value) {
  return String(value ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

/**
 * @param {unknown} value
 * @param {string} name
 */
function parseBoolString(value, name) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  fail(`${name} must be 'true' or 'false' (got: ${value})`);
}

/**
 * @param {unknown} value
 * @param {string} name
 * @returns {boolean | undefined}
 */
function parseOptionalBoolString(value, name) {
  if (value === undefined) return undefined;
  const raw = String(value ?? '').trim();
  if (!raw) return undefined;
  return parseBoolString(raw, name);
}

/**
 * @param {string} outputPath
 * @param {Record<string, string>} values
 */
function writeGithubOutput(outputPath, values) {
  if (!outputPath) return;
  const lines = Object.entries(values).map(([k, v]) => `${k}=${String(v ?? '')}`);
  fs.appendFileSync(outputPath, `${lines.join('\n')}\n`, 'utf8');
}

/**
 * @param {string} filePath
 * @returns {string}
 */
function readJsonVersionFromDisk(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = JSON.parse(raw);
  return String(parsed?.version ?? '').trim();
}

/**
 * @param {string} gitPath
 * @returns {string}
 */
function readJsonVersionFromGit(gitPath) {
  const raw = execFileSync('git', ['show', `origin/main:${gitPath}`], {
    env: process.env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    timeout: 10_000,
  });
  const parsed = JSON.parse(String(raw ?? ''));
  return String(parsed?.version ?? '').trim();
}

/**
 * @param {string} override
 * @param {string} preset
 */
function resolveOverride(override, preset) {
  return override === 'preset' ? preset : override;
}

/**
 * @param {boolean} changed
 * @param {string} bump
 */
function shouldBumpComponent(changed, bump) {
  if (!changed) return 'none';
  return bump;
}

/** @param {readonly string[]} deployTargets */
export function resolvePackagePublicationTargets(deployTargets) {
  return {
    publishCli: deployTargets.includes('cli'),
    publishStack: deployTargets.includes('stack'),
    publishServer: deployTargets.includes('server_runner'),
  };
}

function resolveBumpPlan({
  environment, deployTargets, forceDeploy,
  changedUi, changedCliRaw, changedStackRaw, changedServerRaw, changedWebsite, changedShared,
  versionedAppChanged, versionedCliChanged, versionedStackChanged, versionedServerChanged,
  uiExpoAction, desktopMode, webRequested, readCandidateVersion, readMainVersion,
  bumpPreset = 'none', bumpAppOverride = 'preset', bumpCliOverride = 'preset', bumpStackOverride = 'preset',
  resumeCliVersion = '', resumeStackVersion = '', resumeServerVersion = '',
}) {
  const { publishCli, publishStack, publishServer } = resolvePackagePublicationTargets(deployTargets);

  const changedApp = versionedAppChanged ?? (changedUi || changedShared);
  const changedCli = versionedCliChanged ?? (changedCliRaw || changedShared);
  const changedStack = versionedStackChanged ?? (changedStackRaw || changedShared);
  const changedServer = versionedServerChanged ?? (changedServerRaw || changedShared);

  // Selection bounds publication too; a shared change or force cannot add an excluded product.
  const publishCliBinaries = publishCli;
  const publishServerRuntime = publishServer || (deployTargets.includes('server') && (changedServer || forceDeploy));
  const publishUiWeb = shouldPublishUiWeb({
    deployTargets,
    uiExpoAction: uiExpoAction,
    desktopMode: desktopMode,
    publishUiWeb: webRequested,
  });
  const publishDockerRelay = publishServerRuntime;
  const publishDockerDevBox = publishCliBinaries;

  const bumpApp = shouldBumpComponent(changedApp, resolveOverride(bumpAppOverride, bumpPreset));
  const bumpCli = shouldBumpComponent(changedCli, resolveOverride(bumpCliOverride, bumpPreset));
  const bumpStack = shouldBumpComponent(changedStack, resolveOverride(bumpStackOverride, bumpPreset));
  const bumpServer = shouldBumpComponent(changedServer, bumpPreset);
  const bumpWebsite = shouldBumpComponent(changedWebsite, bumpPreset);

  // Production safety: refuse publishing without a version change.
  if (environment === 'production') {
    if (publishCli && bumpCli === 'none') {
      const devVersion = readCandidateVersion('apps/cli/package.json');
      const mainVersion = readMainVersion('apps/cli/package.json');
      if (!devVersion || !mainVersion) {
        throw new Error('Unable to resolve cli versions for production validation.');
      }
      if (devVersion === mainVersion && resumeCliVersion !== devVersion) {
        throw new Error(`Refusing production deploy_targets includes cli without a version change (dev and main both at ${devVersion}). Set bump!=none or bump_cli_override!=none.`);
      }
    }

    if (publishStack && bumpStack === 'none') {
      const devVersion = readCandidateVersion('apps/stack/package.json');
      const mainVersion = readMainVersion('apps/stack/package.json');
      if (!devVersion || !mainVersion) {
        throw new Error('Unable to resolve stack versions for production validation.');
      }
      if (devVersion === mainVersion && resumeStackVersion !== devVersion) {
        throw new Error(`Refusing production deploy_targets includes stack without a version change (dev and main both at ${devVersion}). Set bump!=none or bump_stack_override!=none.`);
      }
    }

    if (publishServer && bumpServer === 'none') {
      const runnerDevPath = 'packages/relay-server/package.json';
      const devVersion = readCandidateVersion(runnerDevPath);

      let mainVersion = '';
      try {
        mainVersion = readMainVersion(runnerDevPath);
      } catch {
        mainVersion = '';
      }

      if (mainVersion && devVersion && devVersion === mainVersion && resumeServerVersion !== devVersion) {
        throw new Error(`Refusing production deploy_targets includes server without a version change (dev and main both at ${devVersion}). Set bump!=none.`);
      }
    }
  }

  const shouldBump = [bumpApp, bumpCli, bumpStack, bumpServer, bumpWebsite].some((v) => v !== 'none');

  return {
    publish_cli: publishCli,
    publish_stack: publishStack,
    publish_server: publishServer,
    publish_cli_binaries: publishCliBinaries,
    publish_server_runtime: publishServerRuntime,
    publish_ui_web: publishUiWeb,
    publish_docker_relay: publishDockerRelay,
    publish_docker_dev_box: publishDockerDevBox,
    bump_app: bumpApp,
    bump_cli: bumpCli,
    bump_stack: bumpStack,
    bump_server: bumpServer,
    bump_website: bumpWebsite,
    should_bump: shouldBump,
  };
}

/**
 * @param {{ repoRoot: string; environment: string; sourceSha: string; resumeVersions?: { cli?: string, stack?: string, server?: string };
 * dispatch: { baseRef: string; deployTargets: string[]; forceDeploy: boolean;
 * uiExpoAction: string; desktopMode: string; publishUiWeb: boolean } }} input
 */
export function resolveSourceBumpPlan({ repoRoot, environment, sourceSha, dispatch, resumeVersions = {} }) {
  // Read remote release identities without moving a local checkout, branch or tag.
  const hotfix = dispatch.baseRef !== 'main' && dispatch.baseRef !== 'preview';
  const refs = resolveRemoteReleasePlanningRefs({
    repoRoot, branchNames: [...new Set(['main', ...(hotfix ? [] : [dispatch.baseRef])])],
    objectIds: [sourceSha],
    tagPrefixes: Object.values(versionedComponents).map(({ baselineTagPrefix }) => baselineTagPrefix),
  });
  const baseSha = hotfix ? refs.tags[dispatch.baseRef] : refs.branches[dispatch.baseRef];
  if (!baseSha) throw new Error(`[release] planning base ${dispatch.baseRef} is missing on origin`);
  const { outputs: changed, risks } = computeChangedComponents({ baseRefs: [baseSha], head: sourceSha, repoRoot });
  const versioned = computeVersionedComponentChanges({ environment, head: sourceSha, remoteTagRefs: refs.tags, repoRoot });
  const readVersion = (sha, path) => JSON.parse(execFileSync('git', ['show', `${sha}:${path}`], {
    cwd: repoRoot, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  })).version;
  const plan = resolveBumpPlan({
    environment, deployTargets: dispatch.deployTargets, forceDeploy: dispatch.forceDeploy,
    uiExpoAction: dispatch.uiExpoAction, desktopMode: dispatch.desktopMode, webRequested: dispatch.publishUiWeb,
    changedUi: changed.changed_ui === 'true', changedCliRaw: changed.changed_cli === 'true',
    changedStackRaw: changed.changed_stack === 'true', changedServerRaw: changed.changed_server === 'true',
    changedWebsite: changed.changed_website === 'true', changedShared: changed.changed_shared === 'true',
    versionedAppChanged: versioned.changed_app === 'true', versionedCliChanged: versioned.changed_cli === 'true',
    versionedStackChanged: versioned.changed_stack === 'true', versionedServerChanged: versioned.changed_server === 'true',
    resumeCliVersion: resumeVersions.cli, resumeStackVersion: resumeVersions.stack, resumeServerVersion: resumeVersions.server,
    readCandidateVersion: (path) => readVersion(sourceSha, path),
    readMainVersion: (path) => readVersion(refs.branches.main, path),
  });
  const { reuseVersion } = resolveUiWebCandidate({
    repoRoot, sourceSha, environment, selected: plan.publish_ui_web,
  });
  const deployServer = dispatch.deployTargets.includes('server');
  const deployWebsite = dispatch.deployTargets.includes('website');
  const deployDocs = dispatch.deployTargets.includes('docs');
  const deployments = deployServer || deployWebsite || deployDocs ? resolveDeployPlan({
    repoRoot, deployEnvironment: environment, sourceRef: sourceSha, forceDeploy: dispatch.forceDeploy,
    deployServer, deployWebsite, deployDocs,
  }) : undefined;
  return {
    bumpPlan: {
      deploy_server_needed: deployments?.server.needed, bump_server: plan.bump_server,
      deploy_website_needed: deployments?.website.needed, bump_website: plan.bump_website,
      deploy_docs_needed: deployments?.docs.needed,
      publish_docker_relay: plan.publish_docker_relay, publish_docker_dev_box: plan.publish_docker_dev_box,
      publish_cli: plan.publish_cli, publish_cli_binaries: plan.publish_cli_binaries, publish_stack: plan.publish_stack,
      publish_server_runtime_needed: plan.publish_server_runtime, publish_ui_web_needed: plan.publish_ui_web,
      npm_publish_stack_needed: plan.publish_stack, npm_publish_server_needed: plan.publish_server,
    },
    resumeVersions: reuseVersion ? { 'ui-web': reuseVersion } : {},
    risks,
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      environment: { type: 'string' },
      'bump-preset': { type: 'string' },
      'bump-app-override': { type: 'string', default: 'preset' },
      'bump-cli-override': { type: 'string', default: 'preset' },
      'bump-stack-override': { type: 'string', default: 'preset' },
      'deploy-targets': { type: 'string', default: '' },
      'ui-expo-action': { type: 'string', default: 'none' },
      'desktop-mode': { type: 'string', default: 'none' },
      'publish-ui-web': { type: 'string', default: 'true' },
      'force-deploy': { type: 'string', default: 'false' },
      'changed-ui': { type: 'string' },
      'changed-cli': { type: 'string' },
      'changed-stack': { type: 'string' },
      'changed-server': { type: 'string' },
      'changed-website': { type: 'string' },
      'changed-shared': { type: 'string' },
      'versioned-app-changed': { type: 'string' },
      'versioned-cli-changed': { type: 'string' },
      'versioned-stack-changed': { type: 'string' },
      'versioned-server-changed': { type: 'string' },
      'resume-cli-version': { type: 'string', default: '' },
      'resume-stack-version': { type: 'string', default: '' },
      'resume-server-version': { type: 'string', default: '' },
      'require-materialized': { type: 'boolean', default: false },
      'github-output': { type: 'string', default: '' },
    },
    allowPositionals: false,
  });

  const environment = String(values.environment ?? '').trim();
  if (!environment) fail('--environment is required');
  if (environment !== 'dev' && environment !== 'preview' && environment !== 'production') {
    fail(`--environment must be 'dev', 'preview', or 'production' (got: ${environment})`);
  }

  const bumpPreset = String(values['bump-preset'] ?? '').trim();
  if (!bumpPreset) fail('--bump-preset is required');
  if (!['none', 'patch', 'minor', 'major'].includes(bumpPreset)) {
    fail(`--bump-preset must be one of: none, patch, minor, major (got: ${bumpPreset})`);
  }
  if (values['require-materialized'] === true && bumpPreset !== 'none') {
    fail(MATERIALIZED_RELEASE_BUMP_ADMISSION_MESSAGE);
  }

  const bumpAppOverride = String(values['bump-app-override'] ?? '').trim() || 'preset';
  const bumpCliOverride = String(values['bump-cli-override'] ?? '').trim() || 'preset';
  const bumpStackOverride = String(values['bump-stack-override'] ?? '').trim() || 'preset';

  for (const [name, v] of [
    ['--bump-app-override', bumpAppOverride],
    ['--bump-cli-override', bumpCliOverride],
    ['--bump-stack-override', bumpStackOverride],
  ]) {
    if (!['preset', 'none', 'patch', 'minor', 'major'].includes(v)) {
      fail(`${name} must be one of: preset, none, patch, minor, major (got: ${v})`);
    }
  }

  const deployTargets = parseCsvList(String(values['deploy-targets'] ?? ''));
  const forceDeploy = parseBoolString(values['force-deploy'], '--force-deploy');
  for (const t of deployTargets) {
    if (!releaseTargets.includes(t)) {
      fail(`--deploy-targets contains unsupported entry '${t}'`);
    }
  }

  const changedUi = parseBoolString(values['changed-ui'], '--changed-ui');
  const changedCliRaw = parseBoolString(values['changed-cli'], '--changed-cli');
  const changedStackRaw = parseBoolString(values['changed-stack'], '--changed-stack');
  const changedServerRaw = parseBoolString(values['changed-server'], '--changed-server');
  const changedWebsite = parseBoolString(values['changed-website'], '--changed-website');
  const changedShared = parseBoolString(values['changed-shared'], '--changed-shared');
  const versionedAppChanged = parseOptionalBoolString(values['versioned-app-changed'], '--versioned-app-changed');
  const versionedCliChanged = parseOptionalBoolString(values['versioned-cli-changed'], '--versioned-cli-changed');
  const versionedStackChanged = parseOptionalBoolString(values['versioned-stack-changed'], '--versioned-stack-changed');
  const versionedServerChanged = parseOptionalBoolString(values['versioned-server-changed'], '--versioned-server-changed');
  const resumeCliVersion = String(values['resume-cli-version'] ?? '').trim();
  const resumeStackVersion = String(values['resume-stack-version'] ?? '').trim();
  const resumeServerVersion = String(values['resume-server-version'] ?? '').trim();

  const result = resolveBumpPlan({
    environment, bumpPreset, bumpAppOverride, bumpCliOverride, bumpStackOverride, deployTargets, forceDeploy,
    changedUi, changedCliRaw, changedStackRaw, changedServerRaw, changedWebsite, changedShared,
    versionedAppChanged, versionedCliChanged, versionedStackChanged, versionedServerChanged,
    resumeCliVersion, resumeStackVersion, resumeServerVersion,
    uiExpoAction: String(values['ui-expo-action']), desktopMode: String(values['desktop-mode']),
    webRequested: parseBoolString(values['publish-ui-web'], '--publish-ui-web'),
    readCandidateVersion: (path) => {
      if (path === 'packages/relay-server/package.json' && !fs.existsSync(path)) {
        throw new Error(`Unable to resolve server runner package.json (expected ${path}).`);
      }
      return readJsonVersionFromDisk(path);
    },
    readMainVersion: readJsonVersionFromGit,
  });
  writeGithubOutput(String(values['github-output'] ?? '').trim(), Object.fromEntries(
    Object.entries(result).map(([key, value]) => [key, String(value)]),
  ));

  process.stdout.write(`${JSON.stringify(result)}\n`);
}

const isDirectEntry = process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isDirectEntry) {
  try { main(); } catch (error) { fail(error instanceof Error ? error.message : String(error)); }
}
