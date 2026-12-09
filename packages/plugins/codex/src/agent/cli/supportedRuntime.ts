// The native confinement canary qualified this release. Acquisition follows the
// vendor channel independently; an unqualified runtime must refuse Restricted sessions.
export const CODEX_SUPPORTED_RUNTIME_VERSION = '0.162.1';

export function isCodexToolRestrictionRuntimeQualified(version: string | undefined): boolean {
  return version === CODEX_SUPPORTED_RUNTIME_VERSION;
}

export const CODEX_TOOL_RESTRICTION_RUNTIME_REMEDY =
  'Codex cannot enforce the requested native tool policy for this configuration. '
  + `Select a Codex runtime qualified for tool confinement on this Machine (${CODEX_SUPPORTED_RUNTIME_VERSION}).`;
