#!/usr/bin/env node

// @ts-check

import { appendFile, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openSync, closeSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { pathToFileURL } from 'node:url';

import { RELEASE_CONTROL_BRANCHES } from './validate-release-dispatch.mjs';
import { validateCandidateVersions } from './verify-release-candidate-identity.mjs';
import { parseReleaseVerificationRisks, RELEASE_VERIFICATION_RISK_IDS } from '../release-validation/release-risk.mjs';
import { selectsMobileSubmit } from './lib/ui-release-selection.mjs';
import { fileSha256 } from './lib/release-files.mjs';
import { execFileSyncPortable } from '../lib/exec-file-sync-portable.mjs';
import { downloadReleaseAssetWithRetry } from '../github/lib/release-asset-transfer.mjs';
import { BUNDLE_CANDIDATE_PLATFORMS } from '../tauri/bundle-candidate.mjs';
import { resolveImmutableCandidateIdentity } from './lib/immutable-release-candidate.mjs';
import { normalizeReleaseExecution } from './summarize-release-status.mjs';

const SHA_PATTERN = /^[a-f0-9]{40}$/u;
const DIGEST_PATTERN = /^sha256:[a-f0-9]{64}$/u;
const RESUMABLE_PRODUCTS = new Set(['cli', 'stack', 'server', 'ui-web']);
/** @param {unknown} surfaceId */
const immutableProduct = (surfaceId) => [...RESUMABLE_PRODUCTS].find(
  product => surfaceId === `${product === 'stack' ? 'hstack' : product}-immutable-candidate`,
);

// Older status artifacts dropped product/version when publication succeeded but verification failed.
/** @param {{ requested?: unknown; state?: unknown; result?: unknown; id?: unknown; identity?: { version?: unknown } }} surface */
const legacyPublishedCandidate = (surface) => surface?.requested === true && surface.state === 'partial'
  && surface.result === 'success' && immutableProduct(surface.id) && !surface.identity?.version;
const RESUMABLE_REQUESTED_SURFACES = new Map([
  ['deploy_docs', 'deployDocs'],
  ['deploy_server', 'deployServer'],
  ['deploy_ui', 'deployUi'],
  ['deploy_website', 'deployWebsite'],
  ['docker', 'docker'],
  ['npm', 'npm'],
]);
const RESUMABLE_VERIFIED_SURFACES = new Map([
  ['cli_rolling_release', 'cliRolling'],
  ['hstack_rolling_release', 'stackRolling'],
  ['server_rolling_release', 'serverRolling'],
  ['ui_web_rolling_release', 'uiWebRolling'],
]);
const RESUMABLE_WORKFLOW_EVENTS = new Map([
  ['.github/workflows/nightly-dev.yml', new Set(['schedule', 'workflow_dispatch'])],
  ['.github/workflows/release.yml', new Set(['schedule', 'workflow_dispatch'])],
  ['.github/workflows/release-preview-and-production.yml', new Set(['workflow_dispatch'])],
]);

/** @param {unknown} value @param {string} label */
function asRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`[release] ${label} must be an object`);
  }
  return /** @type {Record<string, unknown>} */ (value);
}

/** @param {unknown} value @param {string} label */
function requiredString(value, label) {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) {
    throw new Error(`[release] ${label} must be a non-empty trimmed string`);
  }
  return value;
}

/** @param {unknown} value @param {string} label */
function requiredSha(value, label) {
  const sha = requiredString(value, label).toLowerCase();
  if (!SHA_PATTERN.test(sha)) throw new Error(`[release] ${label} must be a full commit SHA`);
  return sha;
}

/** @param {unknown} value @param {string} label */
function requiredBoolean(value, label) {
  if (typeof value !== 'boolean') throw new Error(`[release] ${label} must be boolean`);
  return value;
}

/** @param {unknown} value @param {string} label @param {readonly string[]} allowed */
function requiredChoice(value, label, allowed) {
  const selected = requiredString(value, label);
  if (!allowed.includes(selected)) throw new Error(`[release] ${label} is unsupported`);
  return selected;
}

/** @param {unknown} value */
function flattenArtifacts(value) {
  if (!Array.isArray(value)) {
    const page = asRecord(value, 'artifacts response');
    if (!Array.isArray(page.artifacts)) throw new Error('[release] artifacts response must contain artifacts');
    return page.artifacts;
  }
  const flattened = [];
  for (const entry of value) {
    if (entry && typeof entry === 'object' && !Array.isArray(entry) && Array.isArray(entry.artifacts)) {
      flattened.push(...entry.artifacts);
    } else {
      flattened.push(entry);
    }
  }
  return flattened;
}

/**
 * Candidate-bound status and exact-origin successful job steps prove these flows
 * independently of the control SHA. They do not prove store public availability or a chained origin.
 * @param {unknown} value
 * @param {{ runId: number; workflowSha: string; sourceSha: string; expectedSourceSha?: string; operationId?: string; workflowPath: string; channel: string; statusArtifactName?: string; requested: boolean; expoAction: string }} identity
 */
function resolveUiFlowCompletion(value, identity) {
  const completed = { ota: false, nativeIos: false, nativeAndroid: false, apk: false };
  if (!value || !identity.requested || !identity.operationId || identity.sourceSha !== identity.expectedSourceSha
    || !['preview', 'production'].includes(identity.channel)
    || !['.github/workflows/release.yml', '.github/workflows/release-preview-and-production.yml'].includes(identity.workflowPath)) return completed;
  const pages = Array.isArray(value) ? value : [value];
  const jobs = pages.flatMap((page) => {
    const entry = asRecord(page, 'resume jobs response');
    return Array.isArray(entry.jobs) ? entry.jobs : [entry];
  }).map((job) => asRecord(job, 'resume job'));
  const prefixes = identity.workflowPath === '.github/workflows/release-preview-and-production.yml'
    ? [`Publish ${identity.channel} channel / deploy_ui / `]
    : identity.statusArtifactName === `happier-release-status-${identity.channel}`
      ? [`Release ${identity.channel} channel / deploy_ui / `]
      : [`Release ${identity.channel} channel / deploy_ui / `, 'deploy_ui / ', 'Release single channel / deploy_ui / '];
  /** @param {string} name @param {string[]} stepNames */
  const accepted = (name, stepNames, parallelJob = '') => {
    const names = prefixes.map((prefix) => `${prefix}${name}`);
    if (parallelJob) {
      for (const prefix of prefixes) names.push(`${prefix.replace(/deploy_ui \/ $/u, '')}${parallelJob}`);
    }
    const matches = jobs.filter((job) => names.includes(job.name));
    if (matches.length !== 1) return false;
    const job = matches[0];
    if (!Number.isSafeInteger(job.id) || Number(job.id) < 1 || job.run_id !== identity.runId || job.head_sha !== identity.workflowSha
      || job.status !== 'completed' || job.conclusion !== 'success' || !Array.isArray(job.steps)) return false;
    return stepNames.every((stepName) => {
      const matches = job.steps.filter((step) => step && typeof step === 'object' && step.name === stepName);
      return matches.length === 1 && matches[0].status === 'completed' && matches[0].conclusion === 'success';
    });
  };
  if (['ota', 'full'].includes(identity.expoAction)) {
    completed.ota = accepted('promote', ['Publish Android OTA from validated bytes', 'Publish iOS OTA from validated bytes']);
  }
  if (['native', 'native_submit', 'full'].includes(identity.expoAction)) {
    completed.nativeIos = accepted('Mobile native (local runner) / Build (ios)', ['EAS build (pipeline)'], 'Publish native store builds / Build (ios)');
    completed.nativeAndroid = accepted('Mobile native (local runner) / Build (android)', ['EAS build (pipeline)'], 'Publish native store builds / Build (android)');
    completed.apk = accepted('Mobile APK release (local runner) / Sign and publish Android APK', ['Sign and publish APK with trusted control'], 'Publish native APK / Sign and publish Android APK')
      || accepted('Mobile native (local runner) / Sign and publish Android APK', ['Sign and publish APK with trusted control'], 'Publish native store builds / Sign and publish Android APK');
  }
  return completed;
}

/** @param {Record<string, unknown>} artifact @param {number} runId @param {string} workflowSha */
export function inspectReleaseResumeArtifact(artifact, runId, workflowSha) {
  if (!Number.isSafeInteger(artifact.id) || Number(artifact.id) < 1) {
    throw new Error('[release] resume artifact ID is invalid');
  }
  const digest = requiredString(artifact.digest, 'resume artifact digest').toLowerCase();
  if (!DIGEST_PATTERN.test(digest)) throw new Error('[release] resume artifact digest must be SHA-256');
  const workflowRun = asRecord(artifact.workflow_run, 'resume artifact workflow run');
  if (workflowRun.id !== runId || requiredSha(workflowRun.head_sha, 'artifact workflow SHA') !== workflowSha) {
    throw new Error('[release] resume artifact does not belong to the exact origin run and workflow SHA');
  }
  return { id: Number(artifact.id), digest };
}

/** @param {unknown} artifacts @param {Record<string, unknown>} run @param {string} workflowSha @param {string} channel @param {boolean} allowLegacy */
function resolveDesktopArtifacts(artifacts, run, workflowSha, channel, allowLegacy) {
  if (!Number.isSafeInteger(run.run_number) || Number(run.run_number) < 1) {
    throw new Error('[release] desktop origin run number must be a positive safe integer');
  }
  /** @type {Record<string, { id: number; digest: string }>} */
  const selected = {};
  /** @type {Record<string, { id: number; digest: string }>} */
  const finalized = {};
  const seen = new Set();
  for (const rawArtifact of flattenArtifacts(artifacts)) {
    const artifact = asRecord(rawArtifact, 'artifact');
    if (typeof artifact.name !== 'string') continue;
    const prefix = ['tauri-candidate-', 'tauri-updates-'].find((value) => artifact.name.startsWith(value));
    if (!prefix) continue;
    const suffix = artifact.name.slice(prefix.length);
    const environment = ['dev', 'preview', 'production'].find((value) => suffix.startsWith(`${value}-`));
    if (environment && environment !== channel) continue;
    // Only the released single-channel nightly predecessor used unscoped names.
    if (!environment && !allowLegacy) throw new Error('[release] desktop artifact must be channel-scoped for a release origin');
    const platform = environment ? suffix.slice(environment.length + 1) : suffix;
    if (!BUNDLE_CANDIDATE_PLATFORMS.includes(platform)) throw new Error('[release] unknown desktop artifact platform');
    const key = `${prefix}${platform}`;
    if (seen.has(key)) throw new Error('[release] duplicate desktop artifact');
    seen.add(key);
    const admitted = inspectReleaseResumeArtifact(artifact, Number(run.id), workflowSha);
    if (typeof artifact.expired !== 'boolean') throw new Error('[release] desktop artifact expiry must be boolean');
    if (!artifact.expired) (prefix === 'tauri-updates-' ? finalized : selected)[platform] = admitted;
  }
  // The desktop build version embeds the run number its bytes were built with. Only reused bytes carry the origin's
  // number; when nothing is reusable the resumed run rebuilds with its own number, so a later resume binds correctly.
  const reusable = Object.keys(selected).length > 0 || Object.keys(finalized).length > 0;
  return { ...(reusable ? { runNumber: Number(run.run_number) } : {}), artifacts: selected,
    ...(!allowLegacy || Object.keys(finalized).length > 0 ? { finalizedArtifacts: finalized } : {}) };
}

/** @param {{ repository: string; artifactId: number; digest: string; archivePath: string; capture?: typeof execFileSyncPortable }} input */
export async function downloadReleaseResumeArtifact(input) {
  const repository = requiredString(input.repository, 'artifact repository');
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository)) throw new Error('[release] invalid artifact repository');
  if (!Number.isSafeInteger(input.artifactId) || input.artifactId < 1) throw new Error('[release] invalid artifact ID');
  if (!DIGEST_PATTERN.test(input.digest)) throw new Error('[release] invalid artifact digest');
  const archivePath = requiredString(input.archivePath, 'artifact archive path');
  await downloadReleaseAssetWithRetry({
    name: `Actions artifact ${input.artifactId}`,
    download(timeoutMs) {
      const descriptor = openSync(archivePath, 'w');
      try {
        (input.capture ?? execFileSyncPortable)('gh', ['api', `repos/${repository}/actions/artifacts/${input.artifactId}/zip`], {
          stdio: ['ignore', descriptor, 'pipe'], timeout: timeoutMs,
        });
      } finally {
        closeSync(descriptor);
      }
    },
  });
  if (`sha256:${await fileSha256(input.archivePath)}` !== input.digest) {
    throw new Error('[release] downloaded resume artifact digest does not match GitHub metadata');
  }
}

/**
 * @param {{
 *   originRun: unknown;
 *   artifacts: unknown;
 *   rerun?: { id: number; attempt: number };
 *   expected: { repository: string; workflowPath: string; channel: string; sourceSha?: string; operationId?: string; statusArtifactName?: string };
 * }} input
 */
export function inspectReleaseResumeOrigin(input) {
  const run = asRecord(input.originRun, 'origin run');
  const expectedRepository = requiredString(input.expected.repository, 'expected repository');
  const expectedWorkflowPath = requiredString(input.expected.workflowPath, 'expected workflow path');
  const workflowPath = requiredString(run.path, 'origin workflow path');
  const repository = asRecord(run.repository, 'origin run repository');
  const headRepository = asRecord(run.head_repository, 'origin run head repository');
  if (repository.full_name !== expectedRepository || headRepository.full_name !== expectedRepository) {
    throw new Error('[release] resume origin must belong to the expected repository and head repository');
  }
  // Historical origins translate here; callers never broaden the expected workflow.
  const historicalOrigin = expectedWorkflowPath === '.github/workflows/release.yml'
    && ((workflowPath === '.github/workflows/release-preview-and-production.yml' && ['preview', 'production'].includes(input.expected.channel))
      || (workflowPath === '.github/workflows/nightly-dev.yml' && input.expected.channel === 'dev'));
  if (workflowPath !== expectedWorkflowPath && !historicalOrigin) {
    throw new Error(`[release] resume origin workflow path does not match ${expectedWorkflowPath}`);
  }
  const allowedEvents = RESUMABLE_WORKFLOW_EVENTS.get(workflowPath);
  if (!allowedEvents || !allowedEvents.has(requiredString(run.event, 'resume origin event'))) {
    throw new Error('[release] resume origin event is not supported for the expected workflow');
  }
  if ((workflowPath === '.github/workflows/release.yml' && run.event === 'schedule' && input.expected.channel !== 'dev')
    || (workflowPath === '.github/workflows/nightly-dev.yml' && input.expected.channel !== 'dev')) {
    throw new Error('[release] resume origin event and channel do not match the scheduled dev release contract');
  }
  if (!RELEASE_CONTROL_BRANCHES.includes(requiredString(run.head_branch, 'resume origin control branch'))) {
    throw new Error('[release] resume origin control branch is not trusted');
  }
  const rerun = input.rerun;
  const isCurrentRetry = rerun && Number.isSafeInteger(rerun.attempt) && rerun.attempt > 1
    && run.status === 'in_progress' && workflowPath === '.github/workflows/release.yml'
    && run.id === rerun.id && run.run_attempt === rerun.attempt;
  if (run.status !== 'completed' && !isCurrentRetry) {
    throw new Error('[release] resume origin run must be completed');
  }
  if (!Number.isSafeInteger(run.id) || Number(run.id) < 1) {
    throw new Error('[release] resume origin run ID must be a positive safe integer');
  }
  const runId = Number(run.id);
  const workflowSha = requiredSha(run.head_sha, 'resume origin workflow SHA');
  const expectedUrl = `https://github.com/${expectedRepository}/actions/runs/${runId}`;
  if (run.html_url !== expectedUrl) {
    throw new Error('[release] resume origin URL does not bind the expected repository and run ID');
  }

  const artifacts = flattenArtifacts(input.artifacts).map((entry) => asRecord(entry, 'artifact'));
  let statusArtifactName = input.expected.statusArtifactName
    ? requiredString(input.expected.statusArtifactName, 'expected status artifact name') : '';
  if (!statusArtifactName) {
    if (workflowPath === '.github/workflows/release-preview-and-production.yml') {
      statusArtifactName = input.expected.channel === 'preview' && artifacts.some(artifact => artifact.name === 'happier-release-status-preview')
        ? 'happier-release-status-preview' : 'happier-release-status';
    } else {
      const scoped = workflowPath === '.github/workflows/release.yml'
        && (input.expected.channel === 'dev' || artifacts.some(artifact => ['happier-release-status-dev', 'happier-release-status-preview', 'happier-release-status-production'].includes(String(artifact.name))));
      if (scoped && artifacts.some(artifact => artifact.name === 'happier-release-status')) {
        throw new Error('[release] resume status artifact topology is ambiguous');
      }
      statusArtifactName = scoped ? `happier-release-status-${input.expected.channel}` : 'happier-release-status';
    }
  }
  const graphArtifact = workflowPath === '.github/workflows/release.yml'
    && statusArtifactName === `cli-release-operation-${input.expected.channel}`
    && ['dev', 'production'].includes(input.expected.channel);
  if (!graphArtifact && ((workflowPath === '.github/workflows/release.yml' && input.expected.channel === 'dev' && statusArtifactName !== 'happier-release-status-dev')
    || (statusArtifactName !== 'happier-release-status'
    && (!['dev', 'preview', 'production'].includes(input.expected.channel)
      || statusArtifactName !== `happier-release-status-${input.expected.channel}`)))) {
    throw new Error('[release] resume status artifact name must match the requested channel');
  }
  const matches = artifacts.filter(artifact => artifact.name === statusArtifactName);
  if (matches.length !== 1) {
    throw new Error(`[release] resume origin must contain exactly one ${statusArtifactName} artifact`);
  }
  const artifact = matches[0];
  if (artifact.expired !== false) throw new Error('[release] resume status artifact is expired');
  const admitted = inspectReleaseResumeArtifact(artifact, runId, workflowSha);
  return { artifactDigest: admitted.digest, artifactId: admitted.id, workflowSha, workflowPath, statusArtifactName };
}

/**
 * @param {{
 *   originRun: unknown;
 *   artifacts: unknown;
 *   downloadedDigest: string;
 *   status: unknown;
 *   jobs?: unknown;
 *   publishedReleases?: Array<{ tag_name: string; draft: boolean }>;
 *   tagRefs?: Array<{ ref: string; object: { type: string; sha: string } }>;
 *   expected: { repository: string; workflowPath: string; channel: string; sourceSha?: string; operationId?: string; statusArtifactName?: string };
 * }} input
 */
function resolveOperationResume({ status: value, expected }) {
  const status = asRecord(value, 'resume status');
  if (status.schemaVersion !== 1 || status.kind !== 'happier.release-status.v1') {
    throw new Error('[release] resume status uses an unsupported schema');
  }
  const run = asRecord(status.run, 'local resume origin');
  const operationId = requiredString(status.operationId, 'resume status operation');
  const sourceSha = requiredSha(status.sourceSha, 'resume status source SHA');
  const { controlSha, ciRunId } = normalizeReleaseExecution(run);
  if ((run.origin === 'local' ? run.name !== operationId : typeof run.id !== 'number') || operationId !== expected.operationId
      || status.channel !== expected.channel || (expected.sourceSha && sourceSha !== expected.sourceSha)
      || (expected.controlSha && controlSha !== expected.controlSha)
      || (expected.ciRunId && ciRunId !== expected.ciRunId)) {
    throw new Error('[release] local resume origin does not match the admitted release operation');
  }
  if (!Array.isArray(status.surfaces)) throw new Error('[release] resume status surfaces must be an array');
  const observed = Object.create(null);
  const completed = Object.create(null);
  const hostedRuns = Object.create(null);
  for (const surface of status.surfaces) {
    const id = requiredString(surface.id, 'resume node ID');
    if (Object.hasOwn(observed, id)) throw new Error(`[release] duplicate node in local status: ${id}`);
    const identity = asRecord(surface.identity ?? {}, 'resume node identity');
    observed[id] = { result: surface.result, identity };
    if (surface.result === 'success' || surface.result === 'accepted') {
      completed[id] = identity;
    } else if (surface.result === 'pending' && identity.hostedRun !== undefined) {
      const hostedRun = asRecord(identity.hostedRun, 'resume hosted run');
      if (!Number.isSafeInteger(hostedRun.id) || Number(hostedRun.id) < 1
        || hostedRun.url !== `https://github.com/${expected.repository}/actions/runs/${hostedRun.id}`) {
        throw new Error('[release] resume node has an invalid hosted run URL');
      }
      hostedRuns[id] = hostedRun;
    }
  }
  const verificationRisks = status.verificationRisks === undefined ? undefined : parseReleaseVerificationRisks(status.verificationRisks);
  return { sourceSha, controlSha, ciRunId, verificationRisks, nodeIds: Object.keys(observed), completed, hostedRuns, observed };
}

function validateHostedResumeStatus(value, run, expected) {
  const status = asRecord(value, 'resume status');
  if (status.schemaVersion !== 1 || status.kind !== 'happier.release-status.v1') {
    throw new Error('[release] resume status uses an unsupported schema');
  }
  if (status.channel !== expected.channel) {
    throw new Error('[release] resume status channel does not match the requested channel');
  }
  const statusSourceSha = requiredSha(status.sourceSha, 'resume status source SHA');
  if (expected.sourceSha && statusSourceSha !== requiredSha(expected.sourceSha, 'expected source SHA')) {
    throw new Error('[release] resume status source SHA does not match the authorized source SHA');
  }
  const statusRun = asRecord(status.run, 'resume status run');
  const originRun = asRecord(run, 'origin run');
  if (statusRun.id !== originRun.id || statusRun.url !== originRun.html_url) {
    throw new Error('[release] resume status run identity does not match the origin run');
  }
  const statusOperationId = status.operationId === undefined ? '' : requiredString(status.operationId, 'resume status operation');
  const expectedOperationId = expected.operationId ?? '';
  if (statusOperationId !== expectedOperationId) {
    throw new Error('[release] resume status operation does not match the requested operation');
  }
  if (!Array.isArray(status.surfaces)) {
    throw new Error('[release] resume status surfaces must be an array');
  }
  return { status, statusSourceSha, originRun, expectedOperationId };
}

export function resolveReleaseResume(input) {
  if (input.operationOrigin === true) return resolveOperationResume(input);
  const inspected = inspectReleaseResumeOrigin(input);
  const legacyNightly = inspected.workflowPath === '.github/workflows/nightly-dev.yml';
  const devDelivery = input.expected.channel === 'dev';
  const requestedSurfaces = devDelivery
    ? new Map([...RESUMABLE_REQUESTED_SURFACES, ['ui_mobile', 'uiMobile'], ['ui_desktop', 'uiDesktop']])
    : RESUMABLE_REQUESTED_SURFACES;
  const downloadedDigest = requiredString(input.downloadedDigest, 'downloaded status digest').toLowerCase();
  if (downloadedDigest !== inspected.artifactDigest) {
    throw new Error('[release] downloaded resume status artifact digest does not match GitHub metadata');
  }
  const { status, statusSourceSha, originRun, expectedOperationId } = validateHostedResumeStatus(input.status, input.originRun, input.expected);
  /** @type {number | undefined} */
  let desktopOriginRunId;

  /** @type {Record<'cli' | 'stack' | 'server' | 'ui-web', string>} */
  const versions = { cli: '', stack: '', server: '', 'ui-web': '' };
  /** @type {Record<'deployDocs' | 'deployServer' | 'deployUi' | 'deployWebsite' | 'docker' | 'npm', boolean> & { uiMobile?: boolean; uiDesktop?: boolean }} */
  const requested = { deployDocs: false, deployServer: false, deployUi: false, deployWebsite: false, docker: false, npm: false,
    ...(devDelivery ? { uiMobile: false, uiDesktop: false } : {}) };
  /** @type {Record<'cliRolling' | 'deployDocs' | 'deployServer' | 'deployUi' | 'deployWebsite' | 'docker' | 'npm' | 'serverRolling' | 'stackRolling' | 'uiWebRolling', boolean> & { uiMobile?: boolean; uiDesktop?: boolean }} */
  const completed = {
    cliRolling: false,
    deployDocs: false,
    deployServer: false,
    deployUi: false,
    deployWebsite: false,
    docker: false,
    npm: false,
    serverRolling: false,
    stackRolling: false,
    uiWebRolling: false,
    ...(devDelivery ? { uiMobile: false, uiDesktop: false } : {}),
  };
  const resumeInputs = {
    deployUi: { deployWeb: false, expoAction: 'none', desktopMode: 'none' },
    npm: { publishCli: false, publishStack: false, publishServer: false },
  };
  const seenRequestedSurfaces = new Set();
  for (const [index, rawSurface] of status.surfaces.entries()) {
    const surface = asRecord(rawSurface, `resume status surface ${index}`);
    const surfaceId = requiredString(surface.id, `resume status surface ${index} id`);
    if (surfaceId === 'ui_desktop' && devDelivery && surface.requested === true) {
      const identity = asRecord(surface.identity, 'desktop candidate identity');
      if (identity.candidateOriginRunId !== undefined) {
        if (!Number.isSafeInteger(identity.candidateOriginRunId) || Number(identity.candidateOriginRunId) < 1) {
          throw new Error('[release] desktop candidate origin run ID must be a positive safe integer');
        }
        if (identity.candidateOriginRunId !== originRun.id && !(surface.state === 'published' && surface.result === 'accepted')) {
          throw new Error(`[release] resume the original desktop candidate run ${identity.candidateOriginRunId}; chained desktop recovery is not supported`);
        }
      }
      desktopOriginRunId = Number(identity.candidateOriginRunId ?? originRun.id);
    }
    const verifiedCompletionKey = RESUMABLE_VERIFIED_SURFACES.get(surfaceId);
    if (verifiedCompletionKey && surface.requested === true && surface.state === 'complete' && surface.result === 'success') {
      const identity = asRecord(surface.identity, `completed ${surfaceId} identity`);
      if (requiredSha(identity.sourceSha, `completed ${surfaceId} source SHA`) !== statusSourceSha) {
        throw new Error(`[release] completed ${surfaceId} source SHA does not match the release`);
      }
      if (identity.verified !== true) {
        throw new Error(`[release] completed ${surfaceId} must carry verified identity evidence`);
      }
      completed[/** @type {'cliRolling' | 'serverRolling' | 'stackRolling' | 'uiWebRolling'} */ (verifiedCompletionKey)] = true;
    }
    const requestKey = requestedSurfaces.get(surfaceId);
    if (requestKey) {
      const typedRequestKey = /** @type {'deployDocs' | 'deployServer' | 'deployUi' | 'deployWebsite' | 'docker' | 'npm' | 'uiMobile' | 'uiDesktop'} */ (requestKey);
      if (seenRequestedSurfaces.has(surfaceId)) {
        throw new Error(`[release] duplicate resumable requested surface: ${surfaceId}`);
      }
      if (typeof surface.requested !== 'boolean') {
        throw new Error(`[release] resumable requested surface ${surfaceId} must declare requested as boolean`);
      }
      requested[typedRequestKey] = surface.requested;
      seenRequestedSurfaces.add(surfaceId);
      if (surface.requested && surfaceId === 'deploy_ui') {
        try {
          const identity = asRecord(surface.identity, 'requested deploy_ui identity');
          if (requiredSha(identity.sourceSha, 'requested deploy_ui source SHA') !== statusSourceSha) {
            throw new Error('requested deploy_ui source SHA does not match the release');
          }
          resumeInputs.deployUi = {
            deployWeb: requiredBoolean(identity.deployWeb, 'requested deploy_ui deployWeb'),
            expoAction: requiredChoice(identity.expoAction, 'requested deploy_ui expoAction', ['none', 'ota', 'native', 'native_submit', 'full']),
            desktopMode: requiredChoice(identity.desktopMode, 'requested deploy_ui desktopMode', ['none', 'build_only', 'build_and_publish']),
          };
        } catch (error) {
          throw new Error(`[release] cannot reconstruct requested deploy_ui intent: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (surface.requested && surfaceId === 'npm') {
        try {
          const serializedIdentity = asRecord(surface.identity, 'requested npm identity');
          // The retired nightly workflow selected only CLI npm and did not serialize these inputs.
          const identity = legacyNightly ? { publishCli: true, publishStack: false, publishServer: false, ...serializedIdentity } : serializedIdentity;
          if (requiredSha(identity.sourceSha, 'requested npm source SHA') !== statusSourceSha) {
            throw new Error('requested npm source SHA does not match the release');
          }
          resumeInputs.npm = {
            publishCli: requiredBoolean(identity.publishCli, 'requested npm publishCli'),
            publishStack: requiredBoolean(identity.publishStack, 'requested npm publishStack'),
            publishServer: requiredBoolean(identity.publishServer, 'requested npm publishServer'),
          };
          if (!resumeInputs.npm.publishCli && !resumeInputs.npm.publishStack && !resumeInputs.npm.publishServer) {
            throw new Error('no package was selected');
          }
        } catch (error) {
          throw new Error(`[release] cannot reconstruct requested npm intent: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      if (surface.requested && surface.state === 'published' && surface.result === 'accepted') {
        const identity = asRecord(surface.identity, `completed ${surfaceId} identity`);
        if (requiredSha(identity.sourceSha, `completed ${surfaceId} source SHA`) !== statusSourceSha) {
          throw new Error(`[release] completed ${surfaceId} source SHA does not match the release`);
        }
        if (identity.verified !== false) {
          throw new Error(`[release] completed ${surfaceId} must carry accepted, non-verified identity evidence`);
        }
        completed[typedRequestKey] = true;
      }
    }
    const publishedPartial = surface.requested === true && surface.state === 'partial'
      && surface.result === 'success' && immutableProduct(surfaceId);
    if (!publishedPartial && (surface.state !== 'complete' || surface.result !== 'success')) continue;
    if (publishedPartial) asRecord(surface.identity, `published ${publishedPartial} candidate identity`);
    if (!surface.identity || typeof surface.identity !== 'object' || Array.isArray(surface.identity)) continue;
    const identity = /** @type {Record<string, unknown>} */ (surface.identity);
    if (!Object.hasOwn(identity, 'product') && !publishedPartial) continue;
    const rawProduct = requiredString(identity.product ?? publishedPartial, `resume status surface ${index} product`);
    const product = rawProduct === 'hstack' ? 'stack' : rawProduct;
    if (!RESUMABLE_PRODUCTS.has(product)) {
      throw new Error(`[release] unsupported resumable product: ${rawProduct}`);
    }
    if (publishedPartial && product !== publishedPartial) {
      throw new Error('[release] published candidate product does not match its surface');
    }
    if (identity.verified !== true && !(publishedPartial && identity.verified === false)) {
      throw new Error(`[release] resumable ${product} candidate is not owner-verified`);
    }
    if (requiredSha(identity.sourceSha, `resumable ${product} source SHA`) !== statusSourceSha) {
      throw new Error(`[release] resumable ${product} candidate source SHA does not match the release`);
    }
    if (versions[/** @type {'cli' | 'stack' | 'server' | 'ui-web'} */ (product)]) {
      throw new Error(`[release] duplicate resumable ${product} candidate`);
    }
    let version = identity.version;
    if (legacyPublishedCandidate(surface)) {
      const matches = (input.publishedReleases ?? []).filter(release => {
        if (release.draft !== false) return false;
        const candidateVersion = release.tag_name.split('-v').at(-1) ?? '';
        try {
          validateCandidateVersions({ channel: input.expected.channel, versions: { [product]: candidateVersion } });
          if (resolveImmutableCandidateIdentity({ product, version: candidateVersion }).sourceTag !== release.tag_name) return false;
        } catch { return false; }
        return (input.tagRefs ?? []).some(tag => tag.ref === `refs/tags/${release.tag_name}`
          && tag.object.type === 'commit' && tag.object.sha === statusSourceSha);
      });
      if (matches.length !== 1) throw new Error(`[release] cannot recover a unique published ${product} candidate at the release source SHA`);
      version = matches[0].tag_name.split('-v').at(-1);
    }
    versions[/** @type {'cli' | 'stack' | 'server' | 'ui-web'} */ (product)] = requiredString(
      version,
      `resumable ${product} version`,
    );
  }
  const validated = validateCandidateVersions({ channel: input.expected.channel, versions });
  if (!Object.values(validated.versions).some(Boolean)) {
    if (!expectedOperationId) throw new Error('[release] resume origin contains no verified immutable candidates to reuse');
    console.warn('[release] Resume origin has no built immutable candidates; starting a fresh run for the same prepared operation.');
  }
  if (!legacyNightly) {
    for (const surfaceId of requestedSurfaces.keys()) {
      if (!seenRequestedSurfaces.has(surfaceId)) {
        throw new Error(`[release] release resume status is missing requested surface: ${surfaceId}`);
      }
    }
  }
  return {
    sourceSha: statusSourceSha,
    // Older release status artifacts omitted the admitted risks. Preserve their conservative
    // recovery behavior; snapshots from new runs retain both true and false decisions.
    verificationRisks: (() => {
      const admission = status.surfaces.find(surface => surface?.id === 'immutable_candidate_verification');
      const snapshot = admission?.identity?.verificationRisks;
      return snapshot === undefined
        ? Object.fromEntries(RELEASE_VERIFICATION_RISK_IDS.map(id => [id, true]))
        : parseReleaseVerificationRisks(snapshot);
    })(),
    uiCompleted: resolveUiFlowCompletion(input.jobs, {
      runId: Number(originRun.id), workflowSha: inspected.workflowSha, sourceSha: statusSourceSha,
      expectedSourceSha: input.expected.sourceSha, operationId: expectedOperationId, workflowPath: inspected.workflowPath,
      channel: input.expected.channel, statusArtifactName: inspected.statusArtifactName, requested: requested.deployUi, expoAction: resumeInputs.deployUi.expoAction,
    }),
    ...(desktopOriginRunId === undefined ? {} : { desktopOriginRunId }),
    ...((legacyNightly || requested.uiDesktop || (requested.deployUi && resumeInputs.deployUi.desktopMode !== 'none')) && !completed.uiDesktop
      ? { desktop: resolveDesktopArtifacts(input.artifacts, originRun, inspected.workflowSha, input.expected.channel,
        legacyNightly) } : {}),
    versions: validated.versions,
    requested,
    completed,
    ...(!legacyNightly || input.expected.workflowPath === '.github/workflows/release.yml' ? { resumeInputs } : {}),
  };
}

/**
 * Read the runner checkpoint only from the admitted GitHub release origin.
 * A missing graph artifact on a historical run leaves legacy resume in charge.
 */
export async function readHostedReleaseOperationStatus({ repository, channel, runId, rerun, capture = execFileSyncPortable, originRun, artifacts }) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !/^[1-9][0-9]*$/u.test(String(runId))) {
    throw new Error('[release] invalid hosted operation origin');
  }
  const base = `repos/${repository}/actions/runs/${runId}`;
  const api = (path, args = []) => JSON.parse(String(capture('gh', ['api', path, ...args], { encoding: 'utf8' })));
  artifacts ??= api(`${base}/artifacts?per_page=100`, ['--paginate', '--slurp']);
  const statusArtifactName = `cli-release-operation-${channel}`;
  if (!flattenArtifacts(artifacts).some((artifact) => artifact.name === statusArtifactName)) return null;

  originRun ??= api(base);
  const { artifactId, artifactDigest, workflowSha } = inspectReleaseResumeOrigin({ originRun, artifacts, rerun, expected: {
    repository, channel, statusArtifactName, workflowPath: '.github/workflows/release.yml',
  } });
  const dir = await mkdtemp(join(tmpdir(), 'happier-release-resume-'));
  try {
    const archivePath = join(dir, 'status.zip');
    await downloadReleaseResumeArtifact({ repository, artifactId, digest: artifactDigest, archivePath, capture });
    const status = JSON.parse(String(capture('unzip', ['-p', archivePath, 'release-status.json'], { encoding: 'utf8' })));
    if (status.run?.id !== originRun.id || status.run?.url !== originRun.html_url || status.run?.controlSha !== workflowSha) {
      throw new Error('[release] operation checkpoint does not match the hosted origin');
    }
    return status;
  } finally {
    await rm(dir, { recursive: true, force: true }).catch((error) => console.warn(`[release] resume cleanup: ${error.message}`));
  }
}

/** Select the graph checkpoint first, including on an origin cancelled before aggregate status. */
export async function readHostedReleaseResume({ repository, channel, runId, sourceSha, operationId,
  capture = execFileSyncPortable }) {
  if (!/^[\w.-]+\/[\w.-]+$/u.test(repository) || !/^[1-9][0-9]*$/u.test(String(runId))) {
    throw new Error('[release] invalid hosted operation origin');
  }
  const route = `repos/${repository}/actions/runs/${runId}`;
  const api = (path, paginate = false) => JSON.parse(String(capture('gh', ['api', path,
    ...(paginate ? ['--paginate', '--slurp'] : [])], { encoding: 'utf8' })));
  const originRun = api(route);
  const artifacts = api(`${route}/artifacts?per_page=100`, true);
  const graph = await readHostedReleaseOperationStatus({ repository, channel, runId, originRun, artifacts, capture });
  if (graph) {
    // During the migration the aggregate retained evidence for products not yet
    // in the graph. Use that historical record when it is available, unless
    // the checkpoint is from the final graph.
    const hasAggregate = flattenArtifacts(artifacts).some((artifact) =>
      ['happier-release-status', `happier-release-status-${channel}`].includes(artifact.name));
    const ids = new Set(graph.surfaces.map(({ id }) => id));
    const hasTail = channel === 'production' ? ids.has('terminal:main') && ids.has('terminal:latest') : ids.has('terminal:verify');
    // Empty graphs and non-production operations without rolling references
    // have no tail to verify. Final-graph checkpoints carry risks directly.
    const hasNoTailWork = graph.verificationRisks !== undefined
      && (ids.size === 0 || channel !== 'production' && ![...ids].some((id) => id.endsWith(':promote') || id === 'mobile:publish-apk'));
    if (hasTail || hasNoTailWork) return { graph };
    if (!hasAggregate) throw new Error(`[release] origin run ${runId} has a pre-cutover checkpoint without the release tail or historical aggregate`);
  }

  const expected = { repository, channel, sourceSha, operationId, workflowPath: '.github/workflows/release.yml' };
  const inspected = inspectReleaseResumeOrigin({ originRun, artifacts, expected });
  const dir = await mkdtemp(join(tmpdir(), 'happier-legacy-release-resume-'));
  try {
    const archivePath = join(dir, 'status.zip');
    await downloadReleaseResumeArtifact({ repository, artifactId: inspected.artifactId,
      digest: inspected.artifactDigest, archivePath, capture });
    const status = JSON.parse(String(capture('unzip', ['-p', archivePath, 'release-status.json'], { encoding: 'utf8' })));
    if (!graph && operationId && status?.terminal === 'failed' && status.surfaces?.length === 1
        && status.surfaces[0]?.id === 'source_ci_admission') {
      validateHostedResumeStatus(status, originRun, expected);
      return {};
    }
    const jobs = api(`${route}/jobs?filter=latest&per_page=50`, true);
    return { legacy: resolveReleaseResume({ originRun, artifacts, status, jobs,
      downloadedDigest: inspected.artifactDigest, expected,
      ...readLegacyReleaseCandidateEvidence(status, expected, capture),
    }) };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch((error) => console.warn(`[release] resume cleanup: ${error.message}`));
  }
}

function readLegacyReleaseCandidateEvidence(status, expected, capture = execFileSyncPortable) {
  if (!Array.isArray(status?.surfaces) || !status.surfaces.some(legacyPublishedCandidate)) return {};
  const api = (path, query) => String(capture('gh', ['api', '--paginate',
    `repos/${expected.repository}/${path}`, '--jq', `${query} | @json`], { encoding: 'utf8' }))
    .trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const sourceSha = requiredSha(status.sourceSha, 'resume status source SHA');
  return {
    publishedReleases: api('releases?per_page=100', '.[] | {tag_name, draft}'),
    tagRefs: api('git/matching-refs/tags/', `.[] | select(.object.type == "commit" and .object.sha == "${sourceSha}") | {ref, object: {type: .object.type, sha: .object.sha}}`),
  };
}

/**
 * Discover the most recent proven production store-build source for each platform.
 * The graph checkpoint records native completion independently of short-lived native archives.
 * @param {{ repository: string; capture?: typeof execFileSyncPortable }} input
 * @returns {Promise<{ android: { sourceSha: string; runId: number }; ios: { sourceSha: string; runId: number } }>}
 */
export async function resolveLatestProductionNativeBuildSources({ repository, capture = execFileSyncPortable }) {
  /** @type {Partial<Record<'android' | 'ios', { sourceSha: string; runId: number }>>} */
  const sources = {};
  const platforms = /** @type {const} */ (['android', 'ios']);
  try {
    if (!/^[\w.-]+\/[\w.-]+$/u.test(repository)) throw new Error('invalid native baseline repository');
    const api = (endpoint, paginate = false) => JSON.parse(String(capture('gh',
      ['api', endpoint, ...(paginate ? ['--paginate', '--slurp'] : [])], { encoding: 'utf8', maxBuffer: Infinity })));
    for (let page = 1; ; page += 1) {
      const response = asRecord(api(`repos/${repository}/actions/workflows/release.yml/runs?status=completed&per_page=100&page=${page}`), 'native baseline history');
      if (!Array.isArray(response.workflow_runs)) throw new Error('native baseline history must contain workflow_runs');
      if (response.workflow_runs.length === 0) break;
      for (const rawRun of response.workflow_runs) {
        const run = asRecord(rawRun, 'native baseline run');
        if (!Number.isSafeInteger(run.id) || Number(run.id) < 1) throw new Error('invalid native baseline run ID');
        const runId = Number(run.id);
        if (String(run.display_title ?? '').startsWith('RELEASE node (')) continue;
        const artifacts = api(`repos/${repository}/actions/runs/${runId}/artifacts?per_page=100`, true);
        const graph = await readHostedReleaseOperationStatus({ repository, channel: 'production', runId, capture, originRun: run, artifacts });
        if (graph) {
          const sourceSha = requiredSha(graph.sourceSha, 'native baseline source SHA');
          if (graph.channel !== 'production') throw new Error('native baseline checkpoint channel mismatch');
          for (const platform of platforms) {
            const delivered = ['build', 'submit'].every((phase) => {
              const surface = graph.surfaces.find(({ id }) => id === `mobile:${phase}-${platform}`);
              return surface?.requested && surface.state === 'complete'
                && surface.identity?.sourceSha === sourceSha && surface.identity.skipped !== true;
            });
            if (!sources[platform] && delivered) {
              sources[platform] = { sourceSha, runId };
            }
          }
          if (sources.android && sources.ios) return { android: sources.android, ios: sources.ios };
          // U1 and U2 emitted graph checkpoints alongside legacy native jobs.
          if (graph.surfaces.some(({ id }) => id.startsWith('mobile:'))) continue;
        }
        const jobs = api(`repos/${repository}/actions/runs/${runId}/jobs?per_page=100`, true);
        const names = jobs.flatMap(page => page.jobs).filter(job => job.conclusion === 'success').map(job => String(job.name));
        const pending = platforms.filter(platform => !sources[platform]
          && names.some(name => name.startsWith('Release production channel / ') && name.endsWith(` / Build (${platform})`)));
        if (pending.length === 0) continue;
        const expected = { repository, workflowPath: '.github/workflows/release.yml', channel: 'production' };
        const inspected = inspectReleaseResumeOrigin({ originRun: run, artifacts, expected });
        const root = await mkdtemp(join(tmpdir(), 'happier-native-baseline-'));
        try {
          const archivePath = join(root, 'status.zip');
          await downloadReleaseResumeArtifact({ repository, artifactId: inspected.artifactId,
            digest: inspected.artifactDigest, archivePath, capture });
          const status = asRecord(JSON.parse(String(capture('unzip', ['-p', archivePath, 'release-status.json'],
            { encoding: 'utf8' }))), 'native baseline status');
          const resolved = resolveReleaseResume({ originRun: run, artifacts, status, jobs,
            downloadedDigest: inspected.artifactDigest,
            expected: { ...expected, sourceSha: requiredSha(status.sourceSha, 'native baseline source SHA'),
              operationId: requiredString(status.operationId, 'native baseline operation ID') } });
          if (!selectsMobileSubmit(resolved.resumeInputs?.deployUi.expoAction)) continue;
          for (const platform of pending) {
            if (resolved.uiCompleted[platform === 'android' ? 'nativeAndroid' : 'nativeIos']) {
              sources[platform] = { sourceSha: resolved.sourceSha, runId };
            }
          }
        } finally {
          await rm(root, { recursive: true, force: true }).catch(error => {
            console.warn(`[release] Native baseline temporary cleanup failed: ${error instanceof Error ? error.message : String(error)}`);
          });
        }
        if (sources.android && sources.ios) return { android: sources.android, ios: sources.ios };
      }
    }
    throw new Error(`No completed production native build source proof for ${platforms.filter(platform => !sources[platform]).join(', ')}`);
  } catch (cause) {
    throw Object.assign(new Error(`[release] Native baseline unavailable: ${cause instanceof Error ? cause.message : String(cause)}`, { cause }),
      { code: 'HOTFIX_NATIVE_BASELINE_UNAVAILABLE' });
  }
}

/** @param {string} path */
async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

/** @param {string} path @param {Record<string, string | number | boolean>} outputs */
async function writeOutputs(path, outputs) {
  const lines = Object.entries(outputs).map(([key, value]) => `${key}=${value}\n`).join('');
  await appendFile(path, lines, 'utf8');
}

/** @param {string[]} [argv] */
export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      mode: { type: 'string' },
      'artifact-id': { type: 'string' },
      'artifact-digest': { type: 'string' },
      'archive-path': { type: 'string' },
      'origin-run-json': { type: 'string' },
      'artifacts-json': { type: 'string' },
      'status-json': { type: 'string' },
      'jobs-json': { type: 'string' },
      'downloaded-digest': { type: 'string', default: '' },
      'expected-repository': { type: 'string' },
      'expected-workflow': { type: 'string' },
      'expected-channel': { type: 'string' },
      'expected-source-sha': { type: 'string', default: '' },
      'expected-operation-id': { type: 'string', default: '' },
      'status-artifact-name': { type: 'string', default: '' },
      'github-output': { type: 'string' },
    },
    allowPositionals: false,
  });
  const mode = String(values.mode ?? '');
  if (mode === 'download') {
    await downloadReleaseResumeArtifact({
      repository: String(values['expected-repository'] ?? ''),
      artifactId: Number(values['artifact-id']),
      digest: String(values['artifact-digest'] ?? ''),
      archivePath: String(values['archive-path'] ?? ''),
    });
    return;
  }
  const originRun = await readJson(String(values['origin-run-json'] ?? ''));
  const artifacts = await readJson(String(values['artifacts-json'] ?? ''));
  const expected = {
    repository: String(values['expected-repository'] ?? ''),
    workflowPath: String(values['expected-workflow'] ?? ''),
    channel: String(values['expected-channel'] ?? ''),
    sourceSha: String(values['expected-source-sha'] ?? ''),
    operationId: String(values['expected-operation-id'] ?? ''),
    statusArtifactName: String(values['status-artifact-name'] ?? ''),
  };
  const outputPath = String(values['github-output'] ?? '');
  if (!outputPath) throw new Error('[release] --github-output is required');

  if (mode === 'inspect') {
    const inspected = inspectReleaseResumeOrigin({ originRun, artifacts, expected });
    await writeOutputs(outputPath, {
      artifact_digest: inspected.artifactDigest,
      artifact_id: inspected.artifactId,
      workflow_sha: inspected.workflowSha,
    });
    return inspected;
  }
  if (mode === 'resolve') {
    const status = await readJson(String(values['status-json'] ?? ''));
    const resolved = resolveReleaseResume({
      originRun,
      artifacts,
      downloadedDigest: String(values['downloaded-digest'] ?? ''),
      status,
      ...readLegacyReleaseCandidateEvidence(status, expected),
      jobs: values['jobs-json'] ? await readJson(values['jobs-json']) : undefined,
      expected,
    });
    await writeOutputs(outputPath, {
      source_sha: resolved.sourceSha,
      verification_risks_json: JSON.stringify(resolved.verificationRisks),
      desktop_run_number: resolved.desktop?.runNumber ?? '',
      desktop_origin_run_id: resolved.desktopOriginRunId ?? '',
      desktop_artifacts: JSON.stringify(resolved.desktop?.artifacts ?? {}),
      desktop_finalized_artifacts: JSON.stringify(resolved.desktop?.finalizedArtifacts ?? {}),
      cli_version: resolved.versions.cli,
      stack_version: resolved.versions.stack,
      server_version: resolved.versions.server,
      ui_web_version: resolved.versions['ui-web'],
      deploy_docs_requested: resolved.requested.deployDocs,
      deploy_server_requested: resolved.requested.deployServer,
      deploy_ui_requested: resolved.requested.deployUi,
      deploy_website_requested: resolved.requested.deployWebsite,
      docker_requested: resolved.requested.docker,
      npm_requested: resolved.requested.npm,
      ui_mobile_requested: resolved.requested.uiMobile ?? false,
      ui_desktop_requested: resolved.requested.uiDesktop ?? false,
      deploy_docs_complete: resolved.completed.deployDocs,
      deploy_server_complete: resolved.completed.deployServer,
      deploy_ui_complete: resolved.completed.deployUi,
      ui_ota_complete: resolved.uiCompleted.ota,
      ui_native_ios_complete: resolved.uiCompleted.nativeIos,
      ui_native_android_complete: resolved.uiCompleted.nativeAndroid,
      ui_apk_complete: resolved.uiCompleted.apk,
      deploy_website_complete: resolved.completed.deployWebsite,
      docker_complete: resolved.completed.docker,
      npm_complete: resolved.completed.npm,
      ui_mobile_complete: resolved.completed.uiMobile ?? false,
      ui_desktop_complete: resolved.completed.uiDesktop ?? false,
      cli_rolling_complete: resolved.completed.cliRolling,
      stack_rolling_complete: resolved.completed.stackRolling,
      server_rolling_complete: resolved.completed.serverRolling,
      ui_web_rolling_complete: resolved.completed.uiWebRolling,
      deploy_ui_web_requested: resolved.resumeInputs?.deployUi.deployWeb ?? false,
      deploy_ui_expo_action: resolved.resumeInputs?.deployUi.expoAction ?? 'none',
      deploy_ui_desktop_mode: resolved.resumeInputs?.deployUi.desktopMode ?? 'none',
      npm_publish_cli_requested: resolved.resumeInputs?.npm.publishCli ?? false,
      npm_publish_stack_requested: resolved.resumeInputs?.npm.publishStack ?? false,
      npm_publish_server_requested: resolved.resumeInputs?.npm.publishServer ?? false,
    });
    return resolved;
  }
  throw new Error('[release] --mode must be inspect, resolve, or download');
}

const isMain = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (isMain) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
