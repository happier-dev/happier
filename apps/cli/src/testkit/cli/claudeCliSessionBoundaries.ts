import { vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';

import * as persistenceModule from '@/persistence';
import * as authModule from '@/ui/auth';
import * as runClaudeModule from '@/backends/claude/runClaude';
import * as accountSettingsModule from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import * as sessionsHttpModule from '@/session/transport/http/sessionsHttp';
import * as resumeCommandModule from '@/cli/commands/resume';

/**
 * Boundaries a logged-in Claude CLI session start crosses: the credential and settings files,
 * machine registration, the account settings fetch and the session transport. Everything between them (argument parsing, dispatch, the handler) stays real.
 */
export function stubClaudeCliSessionBoundaries(): void {
  vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue({
    token: 'x',
    encryption: { type: 'legacy', secret: new Uint8Array(32) },
  } as any);
  vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ chromeMode: false, machineId: 'machine-1' } as any);
  vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-1' } as any);
  vi.stubEnv('HAPPIER_DAEMON_STARTUP_SOURCE', 'self-restart');
}

export function stubAccountSettings(settings: Record<string, unknown>): void {
  vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
    source: 'cache',
    settings: accountSettingsParse(settings),
    settingsVersion: 1,
    loadedAtMs: 1,
    settingsSecretsReadKeys: [],
    whenRefreshed: null,
  });
}

export const spyRunClaude = () => vi.spyOn(runClaudeModule, 'runClaude').mockResolvedValue(undefined);
export const spyFetchSessionById = () => vi.spyOn(sessionsHttpModule, 'fetchSessionById');
export const spyResumeCommand = () => vi.spyOn(resumeCommandModule, 'handleResumeCommand').mockResolvedValue(undefined);
