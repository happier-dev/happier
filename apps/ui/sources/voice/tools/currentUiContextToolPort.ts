export {
  bindCurrentUiContextVoiceToolPortToAdmission,
} from '@/components/appShell/currentUiContext/currentUiContextVoiceToolBinding';
import type { CurrentUiContextReadResultV1 } from '@happier-dev/protocol/plugins/ui';
import type { CurrentUiContextVoiceToolPort } from '@/components/appShell/currentUiContext/currentUiContextVoiceToolPort';

/**
 * Narrow provider-owned capability passed into one Voice runtime assembly.
 * The port is client-local and attempt-scoped by its consumers; it neither
 * materializes snapshots nor retains semantic payloads outside the AppShell
 * current-context owner.
 */
export type VoiceCurrentUiToolPort = CurrentUiContextVoiceToolPort;

/** What Voice learns of the screen: the snapshot, and the Session "this" and "it" mean on it. */
export type VoiceCurrentUiContext = CurrentUiContextReadResultV1 & Readonly<{
  session?: Readonly<{ sessionId: string; title?: string }>;
  executionRun?: Readonly<{ sessionId: string; runId: string }>;
}>;

/** Adds the open Session to a snapshot. Its name is the page title, which the App leaves out while names aren't shared. */
export function describeVoiceCurrentUi(
  port: Pick<VoiceCurrentUiToolPort, 'readCurrentSessionId' | 'readCurrentSessionRun'>,
  snapshot: CurrentUiContextReadResultV1 | null,
): VoiceCurrentUiContext | null {
  if (!snapshot) return null;
  const sessionId = port.readCurrentSessionId?.();
  const executionRun = snapshot.navigation.screen === 'session/:id/runs/:id' ? port.readCurrentSessionRun?.() : null;
  const title = snapshot.navigation.area === 'session' ? snapshot.navigation.title : undefined;
  return {
    ...snapshot,
    ...(sessionId ? { session: { sessionId, ...(title === undefined ? {} : { title }) } } : {}),
    ...(executionRun ? { executionRun } : {}),
  };
}
