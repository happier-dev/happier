import { extractShellCommand } from '@happier-dev/protocol/activity/shellCommand';
import { isSessionPermissionShellToolName } from '@happier-dev/protocol/runtime/permissionIntentV1';

import { makeToolIdentifier } from './permissionToolIdentifier';

type UnknownRecord = Record<string, unknown>;

function asRecord(value: unknown): UnknownRecord | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  return value as UnknownRecord;
}

function asStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value)) return null;
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== 'string') return null;
    out.push(item);
  }
  return out;
}

/**
 * Apply a Claude-style `updatedPermissions` payload to a session allowlist.
 *
 * This is best-effort: we only apply `addRules` updates with `behavior: 'allow'`.
 */
export function applyUpdatedPermissionsToAllowlist(allowedIdentifiers: { add(identifier: string): void }, updatedPermissions: unknown): void {
  if (!Array.isArray(updatedPermissions) || updatedPermissions.length === 0) return;

  for (const update of updatedPermissions) {
    const rec = asRecord(update);
    if (!rec) continue;
    if (rec.type !== 'addRules' || rec.behavior !== 'allow') continue;
    // Claude owns rules written to its settings and can change or revoke them there.
    if (rec.destination !== undefined && rec.destination !== 'session') continue;

    const rules = asStringArray(rec.rules) ?? (Array.isArray(rec.rules) ? (rec.rules as unknown[]) : null);
    if (!rules || rules.length === 0) continue;

    // Rules can be either string identifiers (rare) or objects like `{ toolName, ruleContent }`.
    for (const rule of rules) {
      if (typeof rule === 'string') {
        const trimmed = rule.trim();
        if (trimmed) allowedIdentifiers.add(trimmed);
        continue;
      }

      const ruleRec = asRecord(rule);
      if (!ruleRec) continue;

      const toolName = typeof ruleRec.toolName === 'string' ? ruleRec.toolName.trim() : '';
      if (!toolName) continue;

      const ruleContent = typeof ruleRec.ruleContent === 'string' ? ruleRec.ruleContent.trim() : '';
      if (ruleContent) {
        allowedIdentifiers.add(`${toolName}(${ruleContent})`);
      } else {
        allowedIdentifiers.add(toolName);
      }
    }
  }
}

export function applyAllowedToolsToAllowlist(allowedIdentifiers: { add(identifier: string): void }, allowedTools: unknown): void {
  const list = asStringArray(allowedTools);
  if (!list || list.length === 0) return;
  for (const item of list) {
    const trimmed = item.trim();
    if (trimmed) allowedIdentifiers.add(trimmed);
  }
}

/** Remember what a person's yes allows from now on; a single yes adds nothing. */
export function recordApprovedPermissionAnswer(allowedIdentifiers: { add(identifier: string): void }, answer: Readonly<{
  toolName: string;
  input: unknown;
  decision: string;
  allowedTools?: readonly string[];
  updatedPermissions?: unknown;
}>): void {
  applyUpdatedPermissionsToAllowlist(allowedIdentifiers, answer.updatedPermissions);
  applyAllowedToolsToAllowlist(allowedIdentifiers, answer.allowedTools);
  if (!Array.isArray(answer.allowedTools) && answer.decision === 'approved_for_session') {
    const identifier = makeToolIdentifier(answer.toolName, answer.input);
    if (identifier !== null) allowedIdentifiers.add(identifier);
  }
}

/** Restore a completed request after the handler has validated its approval authority. */
export function applyCompletedRequestApprovalsToAllowlist(allowedIdentifiers: { add(identifier: string): void }, entry: UnknownRecord): void {
  // Older providers could save a whole-tool approval when the request omitted its command.
  const commandlessShell = typeof entry.tool === 'string'
    && isSessionPermissionShellToolName(entry.tool)
    && extractShellCommand(entry.arguments) === null;
  const unfiltered = commandlessShell ? new Set<string>() : null;
  const restored = unfiltered ?? allowedIdentifiers;
  applyUpdatedPermissionsToAllowlist(restored, entry.updatedPermissions);
  applyAllowedToolsToAllowlist(restored, entry.allowedTools ?? entry.allowTools);
  if (unfiltered) {
    for (const identifier of unfiltered) {
      if (!isSessionPermissionShellToolName(identifier)) allowedIdentifiers.add(identifier);
    }
  }
}
