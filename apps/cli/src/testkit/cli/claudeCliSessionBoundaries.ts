import { vi } from 'vitest';

import * as ensureDaemonModule from '@/daemon/ensureDaemon';
import * as persistenceModule from '@/persistence';
import * as authModule from '@/ui/auth';
import * as runClaudeModule from '@/backends/claude/runClaude';
import * as accountSettingsModule from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import * as providerSettingsModule from '@/settings/providerSettings';
import * as sessionsHttpModule from '@/session/transport/http/sessionsHttp';
import * as resumeCommandModule from '@/cli/commands/resume';

/**
 * Boundaries a logged-in Claude CLI session start crosses: the credential and settings files,
 * machine registration, the account-settings network fetch, provider meta defaults and the
 * session transport. Everything between them (argument parsing, dispatch, the handler) stays real.
 */
export function stubClaudeCliSessionBoundaries(): void {
  vi.spyOn(persistenceModule, 'readCredentials').mockResolvedValue({
    token: 'x',
    encryption: { type: 'legacy', secret: new Uint8Array(32) },
  } as any);
  vi.spyOn(persistenceModule, 'readSettings').mockResolvedValue({ chromeMode: false, machineId: 'machine-1' } as any);
  vi.spyOn(authModule, 'ensureMachineIdForCredentials').mockResolvedValue({ machineId: 'machine-1' } as any);
  vi.spyOn(ensureDaemonModule, 'shouldAutoStartDaemonAfterAuth').mockReturnValue(false);
  vi.spyOn(providerSettingsModule, 'resolveProviderOutgoingMessageMetaExtras').mockReturnValue({});
}

export function stubAccountSettings(settings: Record<string, unknown>): void {
  vi.spyOn(accountSettingsModule, 'bootstrapAccountSettingsContext').mockResolvedValue({
    source: 'cache',
    settings,
    settingsVersion: 1,
    loadedAtMs: 1,
    whenRefreshed: null,
  } as any);
}

export const spyRunClaude = () => vi.spyOn(runClaudeModule, 'runClaude').mockResolvedValue(undefined);
export const spyFetchSessionById = () => vi.spyOn(sessionsHttpModule, 'fetchSessionById');
export const spyResumeCommand = () => vi.spyOn(resumeCommandModule, 'handleResumeCommand').mockResolvedValue(undefined);
