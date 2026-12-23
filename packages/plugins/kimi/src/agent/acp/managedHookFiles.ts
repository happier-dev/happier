import { basename, dirname, join } from 'node:path';
import type { AgentAcpRuntimeDefinition } from '@happier-dev/plugin-sdk/agents/runtime';
import { isRecord } from '@happier-dev/plugin-sdk';
import { parse } from 'smol-toml';

import { resolveKimiConfiguredHome } from '../connectedAccount.js';

const managedRoot = process.platform === 'win32' ? 'C:\\Program Files\\Kimi\\Code'
  : process.platform === 'darwin' ? '/Library/Application Support/Kimi/Code' : '/etc/kimi/code';

function declaredPolicy(hooks: unknown) {
  if (hooks === undefined) return [];
  if (!isRecord(hooks)) return null;
  const { disabled, allow_managed_only: allowsManagedOnly } = hooks;
  if (allowsManagedOnly !== undefined && typeof allowsManagedOnly !== 'boolean') return null;
  if (disabled !== undefined && (!Array.isArray(disabled) || !disabled.every(event => typeof event === 'string'))) return null;
  const events = disabled ?? [];
  return [
    ...events.map((event, index) => ({
      key: `disabled-${index}`, name: event, event, enabled: false,
      policyEffect: 'disable_event' as const, definition: { event },
    })),
    ...(allowsManagedOnly ? [{
      key: 'managed-only', name: 'Managed hooks only', event: '', enabled: true,
      policyEffect: 'managed_only' as const, definition: { event: '' },
    }] : []),
  ];
}

export const KIMI_ACP_MANAGED_HOOK_FILES = {
  locations: ({ cwd, env }) => [
    { kind: 'file', path: join(managedRoot, 'policy.toml'), scope: 'managed' },
    { kind: 'file', path: join(managedRoot, 'config.toml'), scope: 'managed' },
    { kind: 'directory', path: join(managedRoot, 'config.d'), scope: 'managed' },
    { kind: 'file', path: join(resolveKimiConfiguredHome(env, cwd), 'config.toml'), scope: 'user' },
  ],
  readTextDocument(text, path) {
    // Kimi Code CLI 2.9.1 hooks and managed-policy format. The inventory never
    // returns hook commands, matchers, or other configuration fields.
    const { hooks } = parse(text.replace(/^\uFEFF/u, ''));
    if (basename(path) === 'policy.toml' && basename(dirname(path)) !== 'config.d') return declaredPolicy(hooks);
    if (hooks === undefined) return [];
    if (!Array.isArray(hooks)) return null;
    const entries = [];
    for (const [index, rule] of hooks.entries()) {
      if (!isRecord(rule) || typeof rule.event !== 'string' || typeof rule.command !== 'string') return null;
      entries.push({ key: String(index), name: rule.event, event: rule.event, definition: { event: rule.event } });
    }
    return entries;
  },
} satisfies NonNullable<AgentAcpRuntimeDefinition['managedHookFiles']>;
