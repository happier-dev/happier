import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import {
  BackendIsolationRefusedError,
  type BackendIsolationBundle,
  type BackendIsolationRequest,
} from '@/runtime/isolation/types';
import { logger } from '@/ui/logger';

import { resolveAgyLaunchProfileDir } from '../acp/agyAcpLaunch';
import { discardAgyConversation } from '../acp/agyConversationStore';

/**
 * agy runs the profile's global hooks (session start, prompt submit, stop) and starts its global
 * MCP servers for every session, and `agy acp` has no switch to leave them out. A helper cannot
 * deny them before they run, so an ephemeral run may only start when neither file configures anything.
 */
const USER_AUTOMATION_FILES = [
  { name: 'hooks.json', collectionKey: 'hooks' },
  { name: 'mcp_config.json', collectionKey: 'mcpServers' },
] as const;

function configuresAutomation(path: string, collectionKey: string): boolean {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return false;
    throw error;
  }
  // agy writes a 0-byte mcp_config.json before any server exists.
  if (text.trim().length === 0) return false;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return true;
    const collection = collectionKey in parsed ? (parsed as Record<string, unknown>)[collectionKey] : parsed;
    return !collection || typeof collection !== 'object' || Object.keys(collection).length > 0;
  } catch {
    // agy also accepts comments and trailing commas; a file Happier cannot read counts as configured.
    return true;
  }
}

/**
 * agy's contribution to an execution run's isolation bundle. An ephemeral helper runs only without
 * user automation, and its conversation (store database, artifacts, title) is deleted when it ends.
 * Retained runs are ordinary agy sessions and pass through unchanged.
 */
export function resolveAgyExecutionRunIsolation(
  request: BackendIsolationRequest,
  baseBundle: BackendIsolationBundle,
): BackendIsolationBundle {
  if (!request.ephemeral) return baseBundle;
  // The same profile the backend launches with: it merges the run's env over the host environment.
  const profileDir = resolveAgyLaunchProfileDir({ ...process.env, ...baseBundle.env });
  for (const file of USER_AUTOMATION_FILES) {
    const path = join(profileDir, 'config', file.name);
    if (configuresAutomation(path, file.collectionKey)) {
      throw new BackendIsolationRefusedError(
        'user_automation_configured',
        `Antigravity cannot run this helper task while global hooks or MCP servers are configured (${path}). `
        + 'Choose another backend for it.',
      );
    }
  }
  return {
    ...baseBundle,
    cleanup: async (context) => {
      try {
        for (const sessionId of context.nativeSessionIds) {
          try {
            await discardAgyConversation(profileDir, sessionId);
          } catch (error) {
            logger.warnFile('[agy] Could not discard a helper conversation', error);
          }
        }
      } finally {
        await baseBundle.cleanup?.(context);
      }
    },
  };
}
