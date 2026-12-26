#!/usr/bin/env node

// @ts-check

import { appendFile, writeFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { parseReleaseVerificationRisks } from '../release-validation/release-risk.mjs';
import { parseReleaseVerificationPolicy } from '../release-validation/resolve-validation-plan.mjs';
import { summarizeReleaseStatus } from './summarize-release-status.mjs';
import { parsePluginSelection } from './plugin-publication.mjs';

/** @param {Record<string, string | undefined>} env @param {string} name */
const value = (env, name) => env[name] === 'true';
/** @param {Record<string, string | undefined>} env @param {string} name */
const result = (env, name) => ['success', 'skipped', 'pending'].includes(env[name] ?? '') ? env[name] : 'failed';
/** @param {Record<string, string | undefined>} env @param {string} name @param {readonly string[]} allowed */
const choice = (env, name, allowed) => allowed.includes(env[name] ?? '') ? env[name] : allowed[0];

/** @param {Record<string, string | undefined>} env */
function baseRun(env) {
  return { id: Number(env.RELEASE_RUN), url: env.RELEASE_RUN_URL, name: env.RELEASE_RUN_NAME };
}

/** @param {'nightly'|'standard'} mode @param {Record<string, string | undefined>} env */
export function projectReleaseStatus(mode, env) {
  const sourceSha = env.SOURCE_SHA;
  const exact = (name) => result(env, name) === 'success';
  const requested = (id, requestedValue, required, evidence) => ({ id, requested: requestedValue, required, evidence });
  const observed = (id, name, verified, recoveryHint, identity = {}) => ({
    id,
    result: result(env, name),
    identity: { sourceSha, verified, ...identity },
    recoveryHint,
  });
  const candidate = (id, product, requestedValue, resultName, versionName, resumeVerifiedName, recoveryHint) => {
    const version = env[versionName] || '';
    const verified = requestedValue
      && exact(resultName)
      && (exact('IMMUTABLE_VERIFICATION_RESULT') || value(env, resumeVerifiedName))
      && version !== '';
    return {
      id,
      result: requestedValue ? (verified ? 'success' : result(env, resultName)) : 'skipped',
      // A published candidate keeps its identity when verification fails, so a resume re-verifies the same bytes.
      identity: { sourceSha, verified, ...(requestedValue && exact(resultName) && version ? { product, version } : {}) },
      recoveryHint,
    };
  };
  const accepted = (id, name, resumeCompleteName, recoveryHint, identity = {}) => ({
    id,
    result: exact(name) || value(env, resumeCompleteName) ? 'accepted' : result(env, name),
    identity: { sourceSha, verified: false, ...identity },
    recoveryHint,
  });
  const promoted = (id, name, resumeCompleteName, recoveryHint, candidateVerifiedName) => {
    const complete = exact(name) || value(env, resumeCompleteName);
    return {
      id,
      result: complete ? 'success' : result(env, name),
      identity: { sourceSha, verified: complete && (exact('RELEASE_VERIFY_RESULT') || value(env, candidateVerifiedName)) },
      recoveryHint,
    };
  };
  const npmPublication = (id, packageName, requestedValue, publishResult, version, integrity, recoveryHint) => {
    const verified = requestedValue && publishResult === 'success' && version !== '' && integrity !== '';
    return {
      id,
      result: requestedValue ? (verified ? 'success' : publishResult) : 'skipped',
      identity: {
        sourceSha,
        verified,
        ...(verified ? { package: packageName, version, integrity } : {}),
      },
      recoveryHint,
    };
  };
  const npmPackage = (id, packageName, requestedValue, resultName, versionName, integrityName, recoveryHint) => npmPublication(
    id, packageName, requestedValue, result(env, resultName), env[versionName] || '', env[integrityName] || '', recoveryHint,
  );
  const pluginRecords = JSON.parse(env.NPM_PLUGINS_JSON || '[]');
  const pluginPublications = parsePluginSelection(env.REQUEST_PLUGINS || '[]').map((id) => {
    const record = pluginRecords.find((entry) => entry.id === id);
    const publishResult = record?.result === 'success' ? 'success' : 'failed';
    const { version = '', integrity = '', packageName = '' } = record ?? {};
    return {
      ...npmPublication(`npm_plugin:${id}`, packageName, true, publishResult, version, integrity, { job: 'publish_plugins', plugin: id }),
      requested: true,
      required: false,
      evidence: 'verified',
    };
  });

  const verificationContext = {
    ...(env.VERIFICATION_RISKS_JSON ? { verificationRisks: parseReleaseVerificationRisks(JSON.parse(env.VERIFICATION_RISKS_JSON)) } : {}),
    ...(env.VERIFICATION_PROFILE ? { verificationPolicy: parseReleaseVerificationPolicy({
      profileId: env.VERIFICATION_PROFILE,
      includeSuiteIds: String(env.INCLUDE_VALIDATION_SUITES ?? '').split(',').map(value => value.trim()).filter(Boolean),
      waiveSuiteIds: String(env.WAIVE_VALIDATION_SUITES ?? '').split(',').map(value => value.trim()).filter(Boolean),
    }) } : {}),
    ...(env.SOURCE_PLATFORM_RESULT === undefined ? {} : { sourceValidationGates: {
      platform: result(env, 'SOURCE_PLATFORM_RESULT'), mysql: result(env, 'SOURCE_MYSQL_RESULT'),
      trustRoots: result(env, 'SOURCE_TRUST_ROOTS_RESULT'),
    } }),
  };

  if (mode === 'nightly') {
    const desktopOriginRunId = Number(env.DESKTOP_ORIGIN_RUN_ID || env.RELEASE_RUN);
    if (!Number.isSafeInteger(desktopOriginRunId) || desktopOriginRunId < 1) {
      throw new Error('[release] desktop candidate origin run ID must be a positive safe integer');
    }
    const item = (id, required, evidence, name, verified, recoveryHint, identity = {}) => ({
      id,
      requested: true,
      required,
      evidence,
      result: evidence === 'accepted' && exact(name) ? 'accepted' : result(env, name),
      identity: { sourceSha, verified, ...identity },
      recoveryHint,
    });
    const candidateItem = (id, product, name, versionName, resumeVerifiedName, recoveryHint) => ({
      ...candidate(id, product, true, name, versionName, resumeVerifiedName, recoveryHint),
      requested: true,
      required: true,
      evidence: 'verified',
    });
    const promotedVerified = (name) => exact(name) && exact('POST_PROMOTION_RESULT');
    const items = [
      ...pluginPublications,
      item('candidate', true, 'verified', 'CANDIDATE_RESULT', exact('CANDIDATE_RESULT'), { job: 'prepare_release_candidate' }),
      item('immutable_candidate_verification', true, 'verified', 'IMMUTABLE_VERIFICATION_RESULT', exact('IMMUTABLE_VERIFICATION_RESULT'), { job: 'release_verify' },
        verificationContext),
      candidateItem('cli-immutable-candidate', 'cli', 'CLI_CANDIDATE_RESULT', 'CLI_CANDIDATE_VERSION', 'CLI_RESUME_VERIFIED', { job: 'cli' }),
      candidateItem('hstack-immutable-candidate', 'stack', 'STACK_CANDIDATE_RESULT', 'STACK_CANDIDATE_VERSION', 'HSTACK_RESUME_VERIFIED', { job: 'hstack' }),
      candidateItem('server-immutable-candidate', 'server', 'SERVER_CANDIDATE_RESULT', 'SERVER_CANDIDATE_VERSION', 'SERVER_RESUME_VERIFIED', { job: 'server_runtime' }),
      candidateItem('runner-immutable-candidate', 'runner', 'RUNNER_CANDIDATE_RESULT', 'RUNNER_CANDIDATE_VERSION', 'RUNNER_RESUME_VERIFIED', { job: 'runner' }),
      candidateItem('ui-web-immutable-candidate', 'ui-web', 'UI_WEB_CANDIDATE_RESULT', 'UI_WEB_CANDIDATE_VERSION', 'UI_WEB_RESUME_VERIFIED', { job: 'ui_web' }),
      item('cli_rolling_release', false, 'verified', 'CLI_RESULT', promotedVerified('CLI_RESULT'), { job: 'promote_cli' }),
      item('hstack_rolling_release', false, 'verified', 'STACK_RESULT', promotedVerified('STACK_RESULT'), { job: 'promote_hstack' }),
      item('server_rolling_release', false, 'verified', 'SERVER_RESULT', promotedVerified('SERVER_RESULT'), { job: 'promote_server' }),
      item('runner_rolling_release', false, 'verified', 'RUNNER_RESULT', promotedVerified('RUNNER_RESULT'), { job: 'promote_runner' }),
      item('ui_web_rolling_release', false, 'verified', 'UI_WEB_RESULT', promotedVerified('UI_WEB_RESULT'), { job: 'promote_ui_web' }),
      ...(env.RELEASE_CHANNEL === 'alpha' ? [] : [item('ui_mobile', false, 'accepted', 'MOBILE_RESULT', false, { job: 'ui_mobile' })]),
      ...(env.RELEASE_CHANNEL === 'alpha' ? [] : [item('ui_desktop', false, 'accepted', 'DESKTOP_RESULT', false, { job: 'ui_desktop' }, { candidateOriginRunId: desktopOriginRunId })]),
      item('docker', false, 'accepted', 'DOCKER_RESULT', false, { job: 'docker' }),
      item('npm', false, 'accepted', 'NPM_RESULT', false, { job: 'publish_npm' }),
      item('post_promotion_identity', false, 'verified', 'POST_PROMOTION_RESULT', exact('POST_PROMOTION_RESULT'), { job: 'verify_promoted' }),
    ];
    return summarizeReleaseStatus({
      run: baseRun(env),
      channel: env.RELEASE_CHANNEL ?? 'dev',
      sourceSha,
      requestedSurfaces: items.map(({ id, requested: isRequested, required, evidence }) => ({ id, requested: isRequested, required, evidence })),
      surfaces: items.map(({ id, result: surfaceResult, identity, recoveryHint }) => ({ id, result: surfaceResult, identity, recoveryHint })),
    });
  }

  const request = {
    cli: value(env, 'REQUEST_CLI'), stack: value(env, 'REQUEST_STACK'), server: value(env, 'REQUEST_SERVER'), runner: value(env, 'REQUEST_RUNNER'), uiWeb: value(env, 'REQUEST_UI_WEB'),
    deployUi: value(env, 'REQUEST_DEPLOY_UI'), deployServer: value(env, 'REQUEST_DEPLOY_SERVER'), deployWebsite: value(env, 'REQUEST_DEPLOY_WEBSITE'), deployDocs: value(env, 'REQUEST_DEPLOY_DOCS'),
    docker: value(env, 'REQUEST_DOCKER'), npm: value(env, 'REQUEST_NPM'), pluginSdk: value(env, 'REQUEST_PLUGIN_SDK'), sdk: value(env, 'REQUEST_SDK'),
  };
  const devDelivery = env.RELEASE_CHANNEL === 'dev';
  const desktopOriginRunId = Number(env.DESKTOP_ORIGIN_RUN_ID || env.RELEASE_RUN);
  if (devDelivery && value(env, 'REQUEST_UI_DESKTOP') && (!Number.isSafeInteger(desktopOriginRunId) || desktopOriginRunId < 1)) {
    throw new Error('[release] desktop candidate origin run ID must be a positive safe integer');
  }
  const deployUiResumeIdentity = env.DEPLOY_UI_WEB !== undefined && env.DEPLOY_UI_DESKTOP_MODE !== undefined
    && env.DEPLOY_UI_EXPO_ACTION !== undefined ? {
    deployWeb: value(env, 'DEPLOY_UI_WEB'),
    expoAction: choice(env, 'DEPLOY_UI_EXPO_ACTION', ['none', 'ota', 'native', 'native_submit', 'full']),
    desktopMode: choice(env, 'DEPLOY_UI_DESKTOP_MODE', ['none', 'build_only', 'build_and_publish']),
  } : env.DEPLOY_UI_EXPO_ACTION ? { expoAction: env.DEPLOY_UI_EXPO_ACTION } : {};
  return summarizeReleaseStatus({
    operationId: env.HMAINT_OPERATION_ID || undefined,
    run: baseRun(env),
    channel: env.RELEASE_CHANNEL,
    sourceSha,
    requestedSurfaces: [
      ...pluginPublications.map(({ id, requested, required, evidence }) => ({ id, requested, required, evidence })),
      // Only production promotes a channel branch; every other channel reports the promotion as skipped.
      ...(env.CHANNEL_PROMOTION_RESULT === undefined ? [] : [requested('channel_promotion', env.RELEASE_CHANNEL === 'production', false, 'verified')]),
      ...(env.GITHUB_LATEST_RESULT === undefined ? [] : [requested('github_latest', env.RELEASE_CHANNEL === 'production', false, 'accepted')]),
      ...(env.HOMEBREW_RESULT === undefined ? [] : [requested('homebrew_tap', value(env, 'REQUEST_HOMEBREW'), false, 'accepted')]),
      requested('candidate', true, true, 'verified'), requested('immutable_candidate_verification', true, true, 'verified'),
      requested('cli-immutable-candidate', request.cli, false, 'verified'), requested('hstack-immutable-candidate', request.stack, false, 'verified'), requested('server-immutable-candidate', request.server, false, 'verified'), requested('runner-immutable-candidate', request.runner, false, 'verified'), requested('ui-web-immutable-candidate', request.uiWeb, false, 'verified'),
      requested('cli_rolling_release', request.cli, false, 'verified'), requested('hstack_rolling_release', request.stack, false, 'verified'), requested('server_rolling_release', request.server, false, 'verified'), requested('runner_rolling_release', request.runner, false, 'verified'), requested('ui_web_rolling_release', request.uiWeb, false, 'verified'),
      requested('deploy_ui', request.deployUi, request.deployUi, 'accepted'), requested('deploy_server', request.deployServer, false, 'accepted'), requested('deploy_website', request.deployWebsite, false, 'accepted'), requested('deploy_docs', request.deployDocs, false, 'accepted'),
      ...(devDelivery ? [requested('ui_mobile', value(env, 'REQUEST_UI_MOBILE'), false, 'accepted'), requested('ui_desktop', value(env, 'REQUEST_UI_DESKTOP'), false, 'accepted')] : []),
      requested('docker', request.docker, false, 'accepted'), requested('npm', request.npm, false, 'accepted'), requested('post_promotion_identity', true, false, 'verified'),
      requested('npm_plugin_sdk', request.pluginSdk, false, 'verified'), requested('npm_plugin_ui', request.pluginSdk, false, 'verified'), requested('npm_sdk', request.sdk, false, 'verified'),
    ],
    surfaces: [
      ...pluginPublications.map(({ id, result, identity, recoveryHint }) => ({ id, result, identity, recoveryHint })),
      ...(env.CHANNEL_PROMOTION_RESULT === undefined ? [] : [observed('channel_promotion', 'CHANNEL_PROMOTION_RESULT', exact('CHANNEL_PROMOTION_RESULT'), { job: 'promote_main' })]),
      ...(env.GITHUB_LATEST_RESULT === undefined ? [] : [accepted('github_latest', 'GITHUB_LATEST_RESULT', '', { job: 'promote_github_latest' })]),
      ...(env.HOMEBREW_RESULT === undefined ? [] : [accepted('homebrew_tap', 'HOMEBREW_RESULT', '', { job: 'publish_homebrew_tap' })]),
      observed('candidate', 'CANDIDATE_RESULT', exact('CANDIDATE_RESULT'), { job: 'prepare_release_candidate' }),
      observed('immutable_candidate_verification', 'IMMUTABLE_VERIFICATION_RESULT', exact('IMMUTABLE_VERIFICATION_RESULT'), { job: 'verify_release_candidates' },
        verificationContext),
      candidate('cli-immutable-candidate', 'cli', request.cli, 'CLI_CANDIDATE_RESULT', 'CLI_VERSION', 'CLI_RESUME_VERIFIED', { job: 'publish_cli_binaries' }),
      candidate('hstack-immutable-candidate', 'stack', request.stack, 'STACK_CANDIDATE_RESULT', 'STACK_VERSION', 'HSTACK_RESUME_VERIFIED', { job: 'publish_hstack_binaries' }),
      candidate('server-immutable-candidate', 'server', request.server, 'SERVER_CANDIDATE_RESULT', 'SERVER_VERSION', 'SERVER_RESUME_VERIFIED', { job: 'publish_server_runtime' }),
      candidate('runner-immutable-candidate', 'runner', request.runner, 'RUNNER_CANDIDATE_RESULT', 'RUNNER_VERSION', 'RUNNER_RESUME_VERIFIED', { job: 'publish_runner_binaries' }),
      candidate('ui-web-immutable-candidate', 'ui-web', request.uiWeb, 'UI_WEB_CANDIDATE_RESULT', 'UI_WEB_VERSION', 'UI_WEB_RESUME_VERIFIED', { job: 'publish_ui_web' }),
      promoted('cli_rolling_release', 'CLI_RESULT', 'CLI_ROLLING_RESUME_COMPLETE', { job: 'promote_cli_binaries' }, 'CLI_RESUME_VERIFIED'),
      promoted('hstack_rolling_release', 'STACK_RESULT', 'STACK_ROLLING_RESUME_COMPLETE', { job: 'promote_hstack_binaries' }, 'HSTACK_RESUME_VERIFIED'),
      promoted('server_rolling_release', 'SERVER_RESULT', 'SERVER_ROLLING_RESUME_COMPLETE', { job: 'promote_server_runtime' }, 'SERVER_RESUME_VERIFIED'),
      promoted('runner_rolling_release', 'RUNNER_RESULT', 'RUNNER_ROLLING_RESUME_COMPLETE', { job: 'promote_runner_binaries' }, 'RUNNER_RESUME_VERIFIED'),
      promoted('ui_web_rolling_release', 'UI_WEB_RESULT', 'UI_WEB_ROLLING_RESUME_COMPLETE', { job: 'promote_ui_web' }, 'UI_WEB_RESUME_VERIFIED'),
      accepted('deploy_ui', 'DEPLOY_UI_RESULT', 'DEPLOY_UI_RESUME_COMPLETE', { job: 'deploy_ui' }, deployUiResumeIdentity),
      accepted('deploy_server', 'DEPLOY_SERVER_RESULT', 'DEPLOY_SERVER_RESUME_COMPLETE', { job: 'deploy_server' }),
      accepted('deploy_website', 'DEPLOY_WEBSITE_RESULT', 'DEPLOY_WEBSITE_RESUME_COMPLETE', { job: 'deploy_website' }),
      accepted('deploy_docs', 'DEPLOY_DOCS_RESULT', 'DEPLOY_DOCS_RESUME_COMPLETE', { job: 'deploy_docs' }),
      accepted('docker', 'DOCKER_RESULT', 'DOCKER_RESUME_COMPLETE', { job: 'publish_docker' }),
      accepted('npm', 'NPM_RESULT', 'NPM_RESUME_COMPLETE', { job: 'publish_npm' },
        env.PUBLIC_SDK_REFUSAL ? { publicSdkRefusal: env.PUBLIC_SDK_REFUSAL } : {}),
      ...(devDelivery ? [
        accepted('ui_mobile', 'MOBILE_RESULT', 'UI_MOBILE_RESUME_COMPLETE', { job: 'ui_mobile' }),
        accepted('ui_desktop', 'DESKTOP_RESULT', 'UI_DESKTOP_RESUME_COMPLETE', { job: 'ui_desktop', action: 'Rerun the separate BUILD — Desktop workflow if it failed; or resume the exact-source release.' }, { candidateOriginRunId: desktopOriginRunId }),
      ] : []),
      observed('post_promotion_identity', 'RELEASE_VERIFY_RESULT', exact('RELEASE_VERIFY_RESULT'), { job: 'release_verify' }),
      npmPackage('npm_plugin_sdk', '@happier-dev/plugin-sdk', request.pluginSdk, 'NPM_PLUGIN_SDK_RESULT', 'NPM_PLUGIN_SDK_VERSION', 'NPM_PLUGIN_SDK_INTEGRITY', { job: 'publish_plugin_sdk_pair' }),
      npmPackage('npm_plugin_ui', '@happier-dev/plugin-ui', request.pluginSdk, 'NPM_PLUGIN_UI_RESULT', 'NPM_PLUGIN_UI_VERSION', 'NPM_PLUGIN_UI_INTEGRITY', { job: 'publish_plugin_sdk_pair' }),
      npmPackage('npm_sdk', '@happier-dev/sdk', request.sdk, 'NPM_SDK_RESULT', 'NPM_SDK_VERSION', 'NPM_SDK_INTEGRITY', { job: 'publish_sdk' }),
    ],
  }, { nonBlockingSurfaceIds: devDelivery ? ['ui_desktop'] : [] });
}

/** @param {ReturnType<typeof projectReleaseStatus>} status @param {'nightly'|'standard'} mode */
export function renderReleaseStatusMarkdown(status, mode) {
  const requestedColumn = mode === 'standard' ? ' | Requested' : '';
  const separatorColumn = mode === 'standard' ? ' | ---' : '';
  const lines = [
    `## ${mode === 'nightly' ? 'Nightly release' : 'Release'} status`,
    `Channel: \`${status.channel}\`  `,
    `Source: \`${status.sourceSha}\`  `,
    `Terminal: **${status.terminal}**`,
    '',
    `| Surface${requestedColumn} | State | Result | Exact identity |`,
    `| ---${separatorColumn} | --- | --- | --- |`,
  ];
  for (const surface of status.surfaces) {
    lines.push(`| ${surface.id}${mode === 'standard' ? ` | ${surface.requested}` : ''} | ${surface.state} | ${surface.result ?? '-'} | ${surface.identity?.verified === true ? 'yes' : 'no'} |`);
  }
  const desktop = status.surfaces.find((surface) => surface.id === 'ui_desktop');
  if (desktop?.requested && desktop.state !== 'published' && desktop.recoveryHint?.action) {
    lines.push('', `Desktop **not delivered (optional)**: ${desktop.recoveryHint.action}`);
  }
  lines.push('', '<details><summary>Exact status JSON</summary>', '', '```json', JSON.stringify(status, null, 2), '```', '</details>', '');
  return `${lines.join('\n')}\n`;
}

/** @param {string[]} [argv] */
export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { mode: { type: 'string' }, out: { type: 'string' }, summary: { type: 'string', default: '' } }, allowPositionals: false });
  const mode = String(values.mode ?? '');
  if (mode !== 'nightly' && mode !== 'standard') throw new Error('--mode must be nightly or standard');
  const out = String(values.out ?? '');
  if (!out) throw new Error('--out is required');
  const status = projectReleaseStatus(mode, process.env);
  await writeFile(out, `${JSON.stringify(status, null, 2)}\n`, 'utf8');
  const summary = String(values.summary ?? '');
  if (summary) await appendFile(summary, renderReleaseStatusMarkdown(status, mode), 'utf8');
  return status;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => { process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`); process.exitCode = 1; });
}
