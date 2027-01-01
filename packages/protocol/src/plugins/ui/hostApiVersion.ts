import { satisfies as semverSatisfies, valid as semverValid, validRange as semverValidRange } from 'semver';
import {
  PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1,
  PLUGIN_UI_HOST_API_COPY_PICTURE_VERSION_V1,
  PLUGIN_UI_HOST_API_ASSIGNMENT_START_RANGE_V1,
  PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1,
  PLUGIN_UI_HOST_API_FILE_HEAD_RANGE_V1,
  PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1,
  PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_RANGE_V1,
  PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_VERSION_V1,
  PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1,
  PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1,
  PLUGIN_UI_HOST_API_VERSIONS_V1,
} from './hostApiDefinition.js';

export * from './hostApiDefinition.js';

/**
 * Compares one explicitly supplied host version with an authored Host API
 * range using ordinary semver prerelease rules.
 */
export function isPluginUiHostApiVersionCompatibleWithVersionV1(
  hostVersion: unknown,
  range: unknown,
): boolean {
  if (typeof hostVersion !== 'string' || typeof range !== 'string') return false;
  const normalizedHostVersion = hostVersion.trim();
  const normalizedRange = range.trim();
  if (
    semverValid(normalizedHostVersion) === null
    || normalizedRange.length === 0
    || semverValidRange(normalizedRange) === null
  ) return false;
  return semverSatisfies(normalizedHostVersion, normalizedRange);
}

/**
 * Current-host artifact admission accepts any supported semantic generation.
 * Explicit older-host checks still compare only the supplied host version.
 */
export function isPluginUiHostApiVersionCompatibleV1(range: unknown): boolean {
  return resolvePluginUiHostApiVersionV1(range) !== null;
}

/**
 * Select the oldest matching generation for an ordinary declaration. Named
 * declarations can opt into a newer method with a 1.13 fallback.
 */
export function resolvePluginUiHostApiVersionV1(range: unknown): (typeof PLUGIN_UI_HOST_API_VERSIONS_V1)[number] | null {
  if (range === PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_RANGE_V1) return PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_VERSION_V1;
  if (range === PLUGIN_UI_HOST_API_ASSIGNMENT_START_RANGE_V1) return PLUGIN_UI_HOST_API_ASSIGNMENT_START_VERSION_V1;
  if (range === PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1) return PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_VERSION_V1;
  if (range === PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1) return PLUGIN_UI_HOST_API_COPY_PICTURE_VERSION_V1;
  if (range === PLUGIN_UI_HOST_API_FILE_HEAD_RANGE_V1) return PLUGIN_UI_HOST_API_FILE_HEAD_VERSION_V1;
  return PLUGIN_UI_HOST_API_VERSIONS_V1.find(version =>
    isPluginUiHostApiVersionCompatibleWithVersionV1(version, range)) ?? null;
}

/** Validate a reply to the guest's own negotiation, including its declared fallback. */
export function isPluginUiHostApiNegotiatedVersionV1(version: unknown, range: unknown): boolean {
  return range === PLUGIN_UI_HOST_API_COPY_PICTURE_RANGE_V1
    || range === PLUGIN_UI_HOST_API_FILE_HEAD_RANGE_V1
    || range === PLUGIN_UI_HOST_API_PAGE_OWNED_NEW_SESSION_RANGE_V1
    || range === PLUGIN_UI_HOST_API_ASSIGNMENT_START_RANGE_V1
    || range === PLUGIN_UI_HOST_API_NEW_SESSION_RECORD_RANGE_V1
    ? isPluginUiHostApiVersionCompatibleWithVersionV1(version, range)
    : version !== null && version === resolvePluginUiHostApiVersionV1(range);
}
