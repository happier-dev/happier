// @ts-check

import { pathToFileURL } from 'node:url';
import { normalizePublicReleaseChannel } from './public-release-rings.mjs';

export function parseArgs(argv) {
  const kv = new Map();
  const flags = new Set();
  const positionals = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith('--')) {
      positionals.push(arg);
      continue;
    }
    if (arg.includes('=')) {
      const idx = arg.indexOf('=');
      kv.set(arg.slice(0, idx), arg.slice(idx + 1));
      continue;
    }
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      kv.set(arg, next);
      i += 1;
      continue;
    }
    flags.add(arg);
  }
  return { kv, flags, positionals };
}

export function normalizeChannel(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return 'stable';
  const normalized = normalizePublicReleaseChannel(value);
  if (!normalized) {
    throw new Error(`[release] invalid channel: ${value} (expected stable|preview|dev)`);
  }
  return normalized;
}

/**
 * Admit the same-run unsigned/finalization phase before publisher effects.
 * Existing retry and resume publication modes keep their own product contracts.
 * @param {{ preparationOnly?: boolean, preparedVersion?: string, retryVersion?: string, resumeVersion?: string, authorizedSha?: string, channel?: string }} options
 */
export function validatePublisherPhaseInputs({ preparationOnly = false, preparedVersion = '', retryVersion = '', resumeVersion = '', authorizedSha = '', channel }) {
  // Publisher concurrency groups key on the raw channel, so an alias would escape them.
  if (channel !== undefined && !['stable', 'preview', 'dev'].includes(channel)) {
    throw new Error(`Noncanonical publisher channel: ${channel}`);
  }
  if ((retryVersion && resumeVersion) || ((preparationOnly || preparedVersion) && (retryVersion || resumeVersion)) || (preparationOnly && preparedVersion)) {
    throw new Error('Unsigned preparation, prepared finalization, retry and resume are mutually exclusive.');
  }
  if ((preparationOnly || preparedVersion || retryVersion || resumeVersion) && !/^[a-f0-9]{40}$/.test(authorizedSha)) {
    throw new Error('authorized_sha must be an exact lowercase 40-character commit SHA for unsigned preparation, prepared finalization, retry or resume.');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  validatePublisherPhaseInputs({
    preparationOnly: process.env.PREPARATION_ONLY === 'true',
    preparedVersion: process.env.PREPARED_VERSION,
    retryVersion: process.env.RETRY_VERSION,
    resumeVersion: process.env.RESUME_VERSION,
    authorizedSha: process.env.AUTHORIZED_SHA,
    channel: process.env.CHANNEL ?? '',
  });
}
