import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

const CANONICAL_TOOL_NAME_ALIASES = new Map([
  ['read_file', 'Read'],
  ['readfile', 'Read'],
  ['view_file', 'Read'],
  ['write_to_file', 'Write'],
  ['apply_diff', 'Patch'],
  ['apply_patch', 'Patch'],
  ['patch', 'Patch'],
  ['diff', 'Diff'],
  ['glob', 'Glob'],
  ['grep', 'Grep'],
  ['grep_search', 'Grep'],
  ['ls', 'LS'],
  ['ls_files', 'LS'],
  ['list_files', 'LS'],
  ['list_dir', 'LS'],
  ['list_directory', 'LS'],
  ['search_code', 'CodeSearch'],
  ['code_search', 'CodeSearch'],
  ['webfetch', 'WebFetch'],
  ['web_fetch', 'WebFetch'],
  ['websearch', 'WebSearch'],
  ['web_search', 'WebSearch'],
  ['exit_plan_mode', 'ExitPlanMode'],
]);

export function resolveCanonicalToolNameAliasV2(name: string, input: unknown): string | null {
  const lower = name.toLowerCase();
  if (lower === 'edit_file' || lower === 'editfile') {
    const changes = input && typeof input === 'object' && 'changes' in input ? input.changes : null;
    return changes && typeof changes === 'object' && !Array.isArray(changes) && Object.keys(changes).length > 0
      ? 'Patch'
      : 'Edit';
  }
  return CANONICAL_TOOL_NAME_ALIASES.get(lower) ?? null;
}

/** The existing native shell family, shared by canonicalization and typed bridge provenance. */
export function isShellToolNameAlias(name: string): boolean {
  const lower = name.toLowerCase();
  return lower === 'execute_command' || lower === 'exec_command'
    || lower === 'execute' || lower === 'bash' || lower === 'shell'
    || name === 'GeminiBash' || name === 'CodexBash';
}

/**
 * Provider tool names for a given canonical tool often differ.
 *
 * For example:
 * - MCP tool calls may surface as `mcp__<server>__<tool>`
 * - ACP providers may surface the canonical tool name directly
 * - Some transports may emit legacy or non-MCP-prefixed variants
 *
 * Keep this list centralized and shared between CLI + UI to prevent drift.
 */
export const CHANGE_TITLE_TOOL_NAME_ALIASES = [
  // Canonical
  'change_title',
  'session_title_set',
  // Alternate delimiter seen in some transports
  'change-title',
  'session-title-set',
  // Preferred MCP naming
  'mcp__happier__change_title',
  'mcp__happier__session_title_set',
  // Legacy MCP naming during migration
  'mcp__happy__change_title',
  'mcp__happy__session_title_set',
  // Non-MCP-prefixed variants seen in some transports/providers
  'happier__change_title',
  'happy__change_title',
  'happier__session_title_set',
  'happy__session_title_set',
  // OpenCode MCP client naming (single underscore between server + tool)
  'happier_change_title',
  'happy_change_title',
  'happier_session_title_set',
  'happy_session_title_set',
] as const;

export const ChangeTitleToolNameAliasSchema = lazyZodSchema(() => z.enum(CHANGE_TITLE_TOOL_NAME_ALIASES));
export type ChangeTitleToolNameAlias = z.infer<typeof ChangeTitleToolNameAliasSchema>;

const CHANGE_TITLE_TOOL_LIKE_ALIASES = new Set<string>([
  ...(CHANGE_TITLE_TOOL_NAME_ALIASES as readonly string[]).map((alias) => alias.replace(/-/g, '_')),
  'set_session_title',
]);

export function isChangeTitleToolNameAlias(name: string): boolean {
  const normalized = typeof name === 'string' ? name.trim().toLowerCase() : '';
  if (!normalized) return false;
  return (CHANGE_TITLE_TOOL_NAME_ALIASES as readonly string[]).includes(normalized);
}

export function isChangeTitleToolLikeName(name: string): boolean {
  const normalized = typeof name === 'string' ? name.trim().toLowerCase().replace(/[\s-]+/g, '_') : '';
  if (!normalized) return false;
  return CHANGE_TITLE_TOOL_LIKE_ALIASES.has(normalized);
}
