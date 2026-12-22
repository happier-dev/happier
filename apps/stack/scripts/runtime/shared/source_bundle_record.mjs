import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

async function readOptionalJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
}

export function sourceRuntimeCandidateKey({ repoDir, component, serverComponent, dbProvider }) {
  // One current product per source/configuration context. Full checkout hashes
  // cannot select this pointer: unconsumed source edits intentionally reuse the
  // captured graph. Its exact completion identity is verified below instead.
  return createHash('sha256').update(JSON.stringify([repoDir, component, serverComponent, dbProvider])).digest('hex');
}

export function sourceBundleCandidatePath({ bundleRoot, candidateKey }) {
  return join(bundleRoot, `candidate-${candidateKey}.json`);
}

/** Read exactly the producer's current locator and its matching completed record.
 * Callers that already hold publication custody may supply the admitted locator. */
export async function readPublishedSourceRuntimeRecord({ bundleRoot, candidateKey, candidate }) {
  candidate ??= await readOptionalJson(sourceBundleCandidatePath({ bundleRoot, candidateKey }));
  if (!candidate?.reuseFingerprint || !/^(?:bundle|runtime)-[^\\/\0]+$/.test(candidate.outputName ?? '')) return null;
  const record = await readOptionalJson(join(bundleRoot, candidate.outputName, 'source-bundle.json'));
  return record?.inputIdentity === candidate.inputIdentity && record?.reuseFingerprint === candidate.reuseFingerprint
    ? record : null;
}

export function projectRemoteGuestCliPayloadEnvironment(env = process.env) {
  const root = String(env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT ?? '').trim();
  return { ...(env.HAPPIER_DEV_GUEST_CLI_EXPORT === '1' ? { HAPPIER_DEV_GUEST_CLI_EXPORT: '1' } : {}),
    ...(root && !/[\0\r\n]/.test(root) ? { HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: root } : {}),
    ...((env.HAPPIER_DEV_GUEST_CLI_EXPORT === '1' || root && !/[\0\r\n]/.test(root))
      && env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA
      ? { HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: env.HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA } : {}) };
}

export async function readSourceRuntimeBundleRecord(entrypoint) {
  return entrypoint
    ? await readOptionalJson(join(resolve(dirname(entrypoint), '../../..'), 'source-bundle.json'))
    : null;
}

/** A completion record can outlive the checkout or package it used to mount. */
export function sourceRuntimeServerDependenciesAvailable(record) {
  // Pinned source trees have their own retained installation and lifecycle.
  if (record.sourceTree) return true;
  const runtimeDir = record.serverDir ?? record.runtimeDir;
  const files = record.runtimeDependencyClosure?.packageFiles;
  // Legacy compiled Server bundles have no inventory. The producer replaces
  // them with a closure whose dependencies have the bundle's own lifetime.
  return Boolean(runtimeDir && Array.isArray(files)
    && files.every(path => existsSync(join(runtimeDir, '../..', path))));
}

export async function readSelectedSourceRuntimeRecord({ stackBaseDir, component, required = true, expectedIdentity, forLaunch = true }) {
  const selected = await readOptionalJson(join(stackBaseDir, 'source-runtime', `selected-${component}.json`));
  if (!selected && !required) return null;
  const record = await readSourceRuntimeBundleRecord(selected?.entrypoint);
  // A stopped Stack's selection no longer pins its bundle; optional readers
  // select again once retention reclaimed it.
  const dependenciesAvailable = !record || !forLaunch || component !== 'server' || sourceRuntimeServerDependenciesAvailable(record);
  if ((!record || !dependenciesAvailable) && !required) return null;
  if (!record?.identity || record.entrypoint !== selected?.entrypoint || !existsSync(record.entrypoint)
    || !dependenciesAvailable || (expectedIdentity && record.identity !== expectedIdentity)) {
    throw Object.assign(
      new Error(`[source-bundle] selected source ${component} bundle is unavailable; explicitly restart the Stack to select current source`),
      { code: 'source_bundle_unavailable' },
    );
  }
  const capture = normalizeSourceCapture(selected.sourceCapture);
  return capture?.revision && capture.inputIdentity === record.sourceCapture?.inputIdentity
    ? { ...record, sourceCapture: capture }
    : record;
}

function normalizeSourceCapture(value) {
  if (!value || typeof value !== 'object' || typeof value.inputIdentity !== 'string'
    || !/^[a-f0-9]{64}$/.test(value.inputIdentity) || typeof value.capturedAt !== 'string'
    || !Number.isFinite(Date.parse(value.capturedAt))) return null;
  const revision = typeof value.revision === 'string' && /^[a-f0-9]{40,64}$/.test(value.revision) ? value.revision : null;
  const overlayDigest = revision && typeof value.overlayDigest === 'string' && /^[a-f0-9]{64}$/.test(value.overlayDigest)
    ? value.overlayDigest : null;
  const base = revision && typeof value.base === 'string' && /^[a-f0-9]{40,64}$/.test(value.base) ? value.base : null;
  return { inputIdentity: value.inputIdentity, capturedAt: new Date(value.capturedAt).toISOString(),
    ...(revision ? { revision, overlayDigest } : {}), ...(base ? { base } : {}) };
}

export function formatSourceCaptureIdentity(capture) {
  return `rev=${capture?.revision ?? 'checkout'} overlay=${capture?.revision ? capture.overlayDigest ?? 'none' : 'unknown'}`;
}

/** Capture metadata belongs to the exact immutable product, never its file mtime. */
export async function readSourceRuntimeCompletionMetadata({ stackBaseDir, component, identity, entrypoint, uiDir }) {
  try {
    if (uiDir) {
      const completionPath = join(dirname(resolve(uiDir)), 'source-bundle.json');
      const record = await readOptionalJson(completionPath);
      if (record?.component !== 'web' || record.uiDir !== resolve(uiDir)) return null;
      return { sourceCapture: normalizeSourceCapture(record.sourceCapture) };
    }
    if (!identity) return null;
    const record = entrypoint ? await readSourceRuntimeBundleRecord(entrypoint)
      : await readSelectedSourceRuntimeRecord({ stackBaseDir, component, required: false, forLaunch: false });
    if (record?.identity !== identity) return null;
    return { sourceCapture: normalizeSourceCapture(record.sourceCapture),
      ...(record.guestPayload ? { guestPayload: record.guestPayload } : {}) };
  } catch { return null; }
}

export async function readSourceRuntimeSourceTime(input) {
  return (await readSourceRuntimeCompletionMetadata(input))?.sourceCapture?.capturedAt ?? null;
}

export function formatSourceRuntimeSourceTimes(sourceTimes, sourceCaptures = {}) {
  const entries = Object.entries(sourceTimes ?? {});
  if (!entries.length) return '';
  const captures = Object.entries(sourceCaptures).map(([component, capture]) => [component, normalizeSourceCapture(capture)]);
  const identities = captures.map(([component, capture]) => `${component}=${capture?.inputIdentity ?? 'unknown'}`);
  const revisions = captures.map(([component, capture]) => `${component}=${capture?.revision ?? (capture ? 'checkout' : 'unknown')}`);
  const overlays = captures.map(([component, capture]) => `${component}=${capture?.revision ? capture.overlayDigest ?? 'none' : 'unknown'}`);
  return `sourceTime ${entries.map(([component, time]) => `${component}=${time ?? 'unknown'}`).join(' ')}`
    + (revisions.length ? ` rev ${revisions.join(' ')} overlay ${overlays.join(' ')}` : '')
    + (identities.length ? ` inputIdentity ${identities.join(' ')}` : '');
}

const SOURCE_TIMES_MARKER = 'HSTACK_SOURCE_RELOAD_SOURCE_TIMES=';

function normalizeSourceTimes(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return Object.fromEntries(['server', 'daemon', 'ui'].filter(component => Object.hasOwn(value, component))
    .map(component => [component, typeof value[component] === 'string' && Number.isFinite(Date.parse(value[component]))
      ? new Date(value[component]).toISOString() : null]));
}

/** Additive metadata on the existing prepared worker pipe; older workers omit it. */
export function parseSourceRuntimeSourceTimesLine(line) {
  if (!line.startsWith(SOURCE_TIMES_MARKER)) return null;
  try { return normalizeSourceTimes(JSON.parse(line.slice(SOURCE_TIMES_MARKER.length))); }
  catch { return null; }
}

export function parseSourceRuntimeSourceCapturesLine(line) {
  if (!line.startsWith(SOURCE_TIMES_MARKER)) return null;
  try { return normalizeSourceCaptures(JSON.parse(line.slice(SOURCE_TIMES_MARKER.length)).sourceCaptures); }
  catch { return null; }
}

function normalizeSourceCaptures(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(['server', 'daemon', 'ui'].flatMap(component => {
    const capture = normalizeSourceCapture(value[component]);
    return capture ? [[component, capture]] : [];
  }));
}

export function emitSourceRuntimeSourceTimes(sourceTimes, sourceCaptures = {}) {
  process.stdout.write(`${SOURCE_TIMES_MARKER}${JSON.stringify({ ...normalizeSourceTimes(sourceTimes),
    sourceCaptures: normalizeSourceCaptures(sourceCaptures) })}\n`);
}
