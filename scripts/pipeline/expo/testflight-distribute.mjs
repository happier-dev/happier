// @ts-check

import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { AscApiError, createAscRequest, resolveAscBuildIdentity, ascListAll, buildAscBaseUrl, loadExpoIosSubmitProfile, resolveBuildIdentityFromEas, resolveBuildIdentityFromLocalArtifact } from './asc-api.mjs';

import {
  MOBILE_STORE_SUBMIT_ENVIRONMENT_CHOICES,
  formatMobileReleaseEnvironment,
  normalizeMobileReleaseEnvironment,
  normalizeMobileReleaseProfile,
  supportsMobileNativeSubmit,
} from './mobile-release-environments.mjs';
import { resolveExternalGroupSelections } from './testflight-group-resolution.mjs';
import { ensureBetaReviewSubmission } from './testflight-beta-review.mjs';
import { readTestflightBuildDetails } from './testflight-build-request.mjs';

function fail(message) {
  console.error(message);
  process.exit(1);
}

function parseBool(value, name) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  fail(`${name} must be 'true' or 'false' (got: ${value})`);
}

function parseChoice(value, name, choices) {
  const raw = String(value ?? '').trim().toLowerCase();
  if (choices.includes(raw)) return raw;
  fail(`${name} must be one of ${choices.join(', ')} (got: ${value})`);
}

function splitCsv(value) {
  return String(value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function isTransientAscReadError(error) {
  if (error instanceof AscApiError) {
    return [408, 425, 429].includes(error.status) || error.status >= 500;
  }
  const transientCodes = new Set([
    'EAI_AGAIN',
    'ECONNREFUSED',
    'ECONNRESET',
    'ENETUNREACH',
    'ENOTFOUND',
    'ETIMEDOUT',
    'UND_ERR_BODY_TIMEOUT',
    'UND_ERR_CONNECT_TIMEOUT',
    'UND_ERR_HEADERS_TIMEOUT',
    'UND_ERR_SOCKET',
  ]);
  let current = error;
  while (current && typeof current === 'object') {
    if (transientCodes.has(String(current.code ?? '').trim())) return true;
    current = current.cause;
  }
  return false;
}

async function ascRequestWithReadRetry({ request, input }) {
  const method = String(input.method ?? 'GET').toUpperCase();
  if (method !== 'GET') return request(input);

  const maxAttempts = 4;
  const baseDelayMs = readNonNegativeInteger(
    process.env.HAPPIER_TESTFLIGHT_READ_RETRY_DELAY_MS,
    2_000,
  );
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await request(input);
    } catch (error) {
      if (!isTransientAscReadError(error) || attempt === maxAttempts) throw error;
      const delayMs = baseDelayMs * (2 ** (attempt - 1));
      console.log(
        `[pipeline] retrying transient App Store Connect read ` +
        `(attempt=${attempt + 1}/${maxAttempts}, delay_ms=${delayMs})`,
      );
      await sleep(delayMs);
    }
  }
  throw new Error('Unreachable App Store Connect read retry state.');
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function readNonNegativeInteger(value, fallback) {
  const parsed = Number.parseInt(String(value ?? '').trim(), 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : fallback;
}

function readProcessingState(build) {
  const state = String(build?.attributes?.processingState ?? '').trim();
  if (['FAILED', 'INVALID'].includes(state)) {
    fail(`App Store Connect build ${build.id} is not distributable (processingState=${state}).`);
  }
  return state;
}

function waitForAscProcessing(deadline) {
  return sleep(Math.max(0, Math.min(30_000, deadline - Date.now())));
}

async function resolveBuildForDistribution({ request, ascAppId, buildNumber, appVersion, waitProcessing, deadline }) {
  while (true) {
    const build = await resolveAscBuildIdentity({ request, ascAppId, buildNumber, appVersion });
    const state = readProcessingState(build);
    if (state === 'VALID') return build;
    if (!waitProcessing || Date.now() >= deadline) {
      fail(
        build
          ? `App Store Connect build ${build.id} is not ready for TestFlight (processingState=${state || 'unknown'}).`
          : `Unable to find App Store Connect build for build_number=${buildNumber}${appVersion ? ` app_version=${appVersion}` : ''}.`,
      );
    }
    console.log(
      build
        ? `[pipeline] waiting for App Store Connect build ${build.id} processingState=${state || 'unknown'}`
        : `[pipeline] waiting for App Store Connect build build_number=${buildNumber}${appVersion ? ` app_version=${appVersion}` : ''}`,
    );
    await waitForAscProcessing(deadline);
  }
}

async function resolveExternalGroups({ request, ascAppId, externalGroupNames }) {
  const groups = await ascListAll({ request, url: buildAscBaseUrl(`/v1/apps/${ascAppId}/betaGroups?limit=200`) });
  const resolved = resolveExternalGroupSelections({ groups, selections: externalGroupNames });
  const availableExternalGroups = groups
    .filter((group) => group?.attributes?.isInternalGroup !== true)
    .map((group) => {
      const id = String(group?.id ?? '').trim();
      const name = String(group?.attributes?.name ?? '').trim();
      return name && id ? `${name} (${id})` : name || id;
    })
    .filter(Boolean);
  return resolved.map((group, index) => {
    if (!group) {
      fail(
        [
          `Unable to find external TestFlight group '${externalGroupNames[index]}' for app ${ascAppId}.`,
          `Available external groups: ${availableExternalGroups.length > 0 ? availableExternalGroups.join(', ') : '<none>'}.`,
        ].join('\n'),
      );
    }
    return group;
  });
}

function isAttachedToGroup(build, groupId) {
  const groups = build?.relationships?.betaGroups?.data;
  return Array.isArray(groups) && groups.some((group) => String(group?.id ?? '').trim() === groupId);
}

async function readBuildForAttachment({ request, buildId }) {
  try {
    const response = await request({ url: buildAscBaseUrl(`/v1/builds/${buildId}?include=betaGroups`) });
    return response?.data;
  } catch (error) {
    if (!(error instanceof AscApiError) || error.status !== 404) throw error;
    // Apple can expose the build in the collection before the individual resource is ready.
    return null;
  }
}

async function attachBuildToGroups({ request, ascAppId, build, groups, waitProcessing, deadline }) {
  const buildId = String(build?.id ?? '').trim();
  for (const group of groups) {
    const groupId = String(group?.id ?? '').trim();
    if (!groupId || isAttachedToGroup(build, groupId)) continue;
    const groupLabel = String(group?.attributes?.name ?? '').trim() || groupId;
    let attachmentError;
    try {
      await request({
        method: 'POST',
        url: buildAscBaseUrl(`/v1/betaGroups/${groupId}/relationships/builds`),
        body: { data: [{ type: 'builds', id: buildId }] },
      });
      console.log(`[pipeline] attached build ${buildId} to TestFlight group ${groupLabel}`);
      continue;
    } catch (error) {
      if (!(error instanceof AscApiError) || error.status !== 404) throw error;
      attachmentError = error;
    }

    let checkGroup = true;
    while (true) {
      const currentBuild = await readBuildForAttachment({ request, buildId });
      if (isAttachedToGroup(currentBuild, groupId)) {
        console.log(`[pipeline] confirmed build ${buildId} is already attached to TestFlight group ${groupLabel}`);
        break;
      }
      if (checkGroup) {
        const currentGroups = await ascListAll({ request, url: buildAscBaseUrl(`/v1/apps/${ascAppId}/betaGroups?limit=200`) });
        if (!currentGroups.some((entry) => String(entry?.id ?? '').trim() === groupId)) throw attachmentError;
        checkGroup = false;
      }
      const state = readProcessingState(currentBuild);
      if (state === 'VALID' && Date.now() < deadline) {
        try {
          await request({
            method: 'POST',
            url: buildAscBaseUrl(`/v1/builds/${buildId}/relationships/betaGroups`),
            body: { data: [{ type: 'betaGroups', id: groupId }] },
          });
          console.log(`[pipeline] attached build ${buildId} to TestFlight group ${groupLabel}`);
          break;
        } catch (error) {
          if (!(error instanceof AscApiError)) throw error;
          attachmentError = error;
          const transient = [404, 408, 425, 429].includes(error.status) || error.status >= 500;
          if (!transient || !waitProcessing || Date.now() >= deadline) {
            if (!isAttachedToGroup(await readBuildForAttachment({ request, buildId }), groupId)) throw error;
            console.log(`[pipeline] confirmed build ${buildId} is already attached to TestFlight group ${groupLabel}`);
            break;
          }
          checkGroup = true;
        }
      }
      if (!waitProcessing || Date.now() >= deadline) throw attachmentError;
      // A VALID build may still return 404 on the relationship route while Apple publishes it.
      console.log(`[pipeline] waiting to attach build ${buildId} to TestFlight group ${groupLabel} (processingState=${state || 'unknown'})`);
      await waitForAscProcessing(deadline);
    }
  }
}

async function main() {
  const repoRoot = path.resolve(process.cwd());
  const { values } = parseArgs({
    options: {
      environment: { type: 'string' },
      profile: { type: 'string', default: '' },
      'external-groups': { type: 'string', default: '' },
      'build-json': { type: 'string', default: '' },
      'eas-build-id': { type: 'string', default: '' },
      'build-number': { type: 'string', default: '' },
      'app-version': { type: 'string', default: '' },
      'submit-beta-review': { type: 'string', default: 'auto' },
      'wait-processing': { type: 'string', default: 'true' },
      'processing-timeout-seconds': { type: 'string', default: '3600' },
      'eas-cli-version': { type: 'string', default: '' },
      'validate-groups-only': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
    },
    allowPositionals: false,
  });

  const environment = normalizeMobileReleaseEnvironment(values.environment);
  if (!environment || !supportsMobileNativeSubmit(environment)) {
    fail(`--environment must be ${JSON.stringify(MOBILE_STORE_SUBMIT_ENVIRONMENT_CHOICES)} (got: ${String(values.environment ?? '').trim() || '<empty>'})`);
  }
  const environmentArg = formatMobileReleaseEnvironment(environment);
  const externalGroups = splitCsv(values['external-groups']);
  if (externalGroups.length === 0) fail('--external-groups is required');

  const requestedProfile = String(values.profile ?? '').trim();
  const submitProfile = normalizeMobileReleaseProfile(requestedProfile) || requestedProfile || environment;
  const dryRun = values['dry-run'] === true;
  const validateGroupsOnly = values['validate-groups-only'] === true;
  const waitProcessing = parseBool(values['wait-processing'], '--wait-processing');
  const submitBetaReview = parseChoice(values['submit-beta-review'], '--submit-beta-review', ['auto', 'true', 'false']);
  const timeoutSeconds = Number.parseInt(String(values['processing-timeout-seconds'] ?? '').trim(), 10);
  if (!Number.isFinite(timeoutSeconds) || timeoutSeconds <= 0) {
    fail(`--processing-timeout-seconds must be a positive integer (got: ${values['processing-timeout-seconds']})`);
  }

  const { ascAppId, ascApiKeyId, ascApiKeyIssuerId } = loadExpoIosSubmitProfile({ repoRoot, submitProfile });
  const privateKeyRaw = String(process.env.APPLE_API_PRIVATE_KEY ?? '').trim();
  if (!privateKeyRaw) {
    fail('APPLE_API_PRIVATE_KEY is required for App Store Connect TestFlight distribution.');
  }

  let buildNumber = String(values['build-number'] ?? '').trim();
  let appVersion = String(values['app-version'] ?? '').trim();
  const buildJsonPath = String(values['build-json'] ?? '').trim();
  // Native-build dry-runs do not guarantee an output file. Ignore any pre-existing file too:
  // it may belong to an earlier build and must not decide whether this dry-run is valid.
  const buildJsonDetails = buildJsonPath && !dryRun ? readTestflightBuildDetails({ buildJsonPath }) : null;
  const easBuildId = String(values['eas-build-id'] ?? '').trim() || String(buildJsonDetails?.easBuildId ?? '').trim();
  const artifactPath = String(buildJsonDetails?.artifactPath ?? '').trim();
  const easCliVersion =
    String(values['eas-cli-version'] ?? '').trim() || String(process.env.EAS_CLI_VERSION ?? '').trim() || '18.0.1';
  if (!buildNumber) buildNumber = String(buildJsonDetails?.buildNumber ?? '').trim();
  if (!appVersion) appVersion = String(buildJsonDetails?.appVersion ?? '').trim();
  if ((!buildNumber || !appVersion) && easBuildId && !dryRun) {
    const resolved = resolveBuildIdentityFromEas({ repoRoot, easBuildId, easCliVersion });
    if (!buildNumber) buildNumber = resolved.buildNumber;
    if (!appVersion) appVersion = resolved.appVersion;
  }
  if ((!buildNumber || !appVersion) && artifactPath && !dryRun) {
    const resolved = resolveBuildIdentityFromLocalArtifact({ artifactPath, env: process.env });
    if (!buildNumber) buildNumber = resolved.buildNumber;
    if (!appVersion) appVersion = resolved.appVersion;
  }
  if (!buildNumber && !dryRun && !validateGroupsOnly) {
    fail('A build number is required. Provide --build-number directly, or pass --eas-build-id / --build-json for EAS-backed or local artifact resolution.');
  }

  console.log(
    [
      `[pipeline] testflight distribute: environment=${environmentArg}`,
      `app=${ascAppId}`,
      `external_groups=${externalGroups.join(', ')}`,
      buildNumber ? `build_number=${buildNumber}` : '',
      appVersion ? `app_version=${appVersion}` : '',
      easBuildId ? `eas_build_id=${easBuildId}` : '',
      artifactPath ? `artifact_path=${artifactPath}` : '',
    ]
      .filter(Boolean)
      .join(' '),
  );

  if (dryRun) return;

  const rawRequest = createAscRequest({
    issuerId: ascApiKeyIssuerId,
    keyId: ascApiKeyId,
    privateKeyPem: privateKeyRaw,
  });
  const request = (input) => ascRequestWithReadRetry({ request: rawRequest, input });
  const groups = await resolveExternalGroups({ request, ascAppId, externalGroupNames: externalGroups });
  for (const group of groups) {
    const groupId = String(group?.id ?? '').trim();
    const groupName = String(group?.attributes?.name ?? '').trim();
    console.log(`[pipeline] validated external TestFlight group ${groupName || groupId}${groupName ? ` (${groupId})` : ''}`);
  }
  if (validateGroupsOnly) return;

  const deadline = Date.now() + timeoutSeconds * 1000;
  const build = await resolveBuildForDistribution({
    request,
    ascAppId,
    buildNumber,
    appVersion,
    waitProcessing,
    deadline,
  });
  await attachBuildToGroups({ request, ascAppId, build, groups, waitProcessing, deadline });
  await ensureBetaReviewSubmission({
    build,
    submitBetaReview,
    request,
    buildAscBaseUrl,
  });
}

await main();
