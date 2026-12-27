import type { RpcHandlerContext } from '@/api/rpc/types';
import { hasInstalledRuntimeAccountCustody } from '@/daemon/lifecycle/requesterWorkAttribution';
import { VoiceSpeechDiagnosticsSettingsV1Schema, type VoiceSpeechDiagnosticsCaptureContextV1 } from '@happier-dev/protocol/voice/diagnostics';
import type { VoiceSpeechDiagnosticArtifactSummaryV1, VoiceSpeechDiagnosticsBackupPolicyV1, VoiceSpeechDiagnosticsHealthV1, VoiceSpeechDiagnosticsSettingsV1 } from '@happier-dev/protocol';

import {
  createVoiceDiagnosticStore,
  type VoiceDiagnosticArtifact,
  type VoiceDiagnosticCapture,
  type VoiceDiagnosticFileCapture,
  VoiceDiagnosticCleanupError,
} from './store';

/** Select optional recording before a Machine request can stage diagnostic audio. */
export function selectMachineVoiceDiagnosticCapture(
  capture: VoiceSpeechDiagnosticsCaptureContextV1 | undefined,
  admission: RpcHandlerContext['machineAdmission'],
): VoiceSpeechDiagnosticsCaptureContextV1 | undefined {
  return capture?.captureAllowed === true && hasInstalledRuntimeAccountCustody(admission)
    ? capture
    : undefined;
}

export type VoiceDiagnosticsController = Readonly<{
  root: string;
  configure(settings: VoiceSpeechDiagnosticsSettingsV1): Promise<void>;
  capture(capture: VoiceDiagnosticCapture): Promise<VoiceDiagnosticArtifact | null>;
  captureFile(capture: VoiceDiagnosticFileCapture): Promise<VoiceDiagnosticArtifact | null>;
  status(): Promise<Readonly<{
    settings: VoiceSpeechDiagnosticsSettingsV1;
    artifacts: readonly VoiceSpeechDiagnosticArtifactSummaryV1[];
    health: VoiceSpeechDiagnosticsHealthV1;
    backupPolicy: VoiceSpeechDiagnosticsBackupPolicyV1;
  }>>;
  deleteAll(): Promise<void>;
  resolveArtifactForExport(artifactId: string): Promise<VoiceDiagnosticArtifact | null>;
  revokeCaptureAuthorization(authorizationId: string): Promise<void>;
}>;

export function createVoiceDiagnosticsController(input: Readonly<{
  happyHomeDir: string;
  createStore?: (settings: VoiceSpeechDiagnosticsSettingsV1) => ReturnType<typeof createVoiceDiagnosticStore>;
}>): VoiceDiagnosticsController {
  let settings = VoiceSpeechDiagnosticsSettingsV1Schema.parse({});
  const makeStore = input.createStore
    ?? ((policy: VoiceSpeechDiagnosticsSettingsV1) => createVoiceDiagnosticStore({ happyHomeDir: input.happyHomeDir, policy }));
  let store = makeStore(settings);
  let tail: Promise<void> = Promise.resolve();
  let captureFailureLatched = false;
  let cleanupHealth: VoiceSpeechDiagnosticsHealthV1['cleanup'] = {
    status: 'healthy',
    code: null,
    ownedEntryCount: 0,
  };
  let operationalCleanupFailure: Extract<
    VoiceSpeechDiagnosticsHealthV1['cleanup'],
    { status: 'required' }
  > | null = null;
  const revokedCaptureAuthorizations = new Set<string>();
  let denyAllCaptureAuthorizations = false;

  function enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = tail.then(operation, operation);
    tail = result.then(() => undefined, () => undefined);
    return result;
  }

  function projectHealth(): VoiceSpeechDiagnosticsHealthV1 {
    return {
      captureFailure: captureFailureLatched,
      cleanup: cleanupHealth,
    };
  }

  function markCleanupRequired(
    code: Extract<VoiceSpeechDiagnosticsHealthV1['cleanup'], { status: 'required' }>['code'],
    ownedEntryCount: number | null = null,
  ): void {
    cleanupHealth = { status: 'required', code, ownedEntryCount };
  }

  function latchOperationalCleanupFailure(
    code: 'cleanup_failed' | 'delete_failed',
    ownedEntryCount: number | null = null,
  ): void {
    operationalCleanupFailure = { status: 'required', code, ownedEntryCount };
    cleanupHealth = operationalCleanupFailure;
  }

  async function inspectStore(options: Readonly<{
    acknowledgeOperationalCleanup?: 'retention' | 'delete_all';
  }> = {}): Promise<readonly VoiceSpeechDiagnosticArtifactSummaryV1[]> {
    try {
      const inspection = await store.inspect();
      if (inspection.cleanupRequired) {
        markCleanupRequired('cleanup_failed', inspection.ownedEntryCount);
      } else {
        if (options.acknowledgeOperationalCleanup === 'delete_all'
          || ((options.acknowledgeOperationalCleanup === 'retention' || inspection.removedExpired)
            && operationalCleanupFailure?.code === 'cleanup_failed')) {
          operationalCleanupFailure = null;
        }
        cleanupHealth = operationalCleanupFailure
          ? { ...operationalCleanupFailure, ownedEntryCount: inspection.ownedEntryCount }
          : {
            status: 'healthy',
            code: null,
            ownedEntryCount: inspection.ownedEntryCount,
          };
      }
      return inspection.artifacts.map((artifact) => ({
        id: artifact.id,
        createdAtMs: artifact.createdAtMs,
        direction: artifact.direction,
        format: artifact.format,
        durationMs: artifact.durationMs,
        byteLength: artifact.byteLength,
      }));
    } catch {
      markCleanupRequired('catalog_unreadable', null);
      return [];
    }
  }

  async function latchCaptureFailure(): Promise<void> {
    await inspectStore();
    captureFailureLatched = true;
  }

  async function captureWithHealth(
    capture: () => Promise<VoiceDiagnosticArtifact | null>,
  ): Promise<VoiceDiagnosticArtifact | null> {
    try {
      const artifact = await capture();
      if (artifact) {
        captureFailureLatched = false;
        await inspectStore({ acknowledgeOperationalCleanup: 'retention' });
      }
      return artifact;
    } catch (error) {
      if (error instanceof VoiceDiagnosticCleanupError) {
        latchOperationalCleanupFailure('cleanup_failed', cleanupHealth.ownedEntryCount);
        await inspectStore();
        return null;
      }
      await latchCaptureFailure();
      return null;
    }
  }

  return {
    root: store.root,
    configure: (next) => enqueue(async () => {
      settings = VoiceSpeechDiagnosticsSettingsV1Schema.parse(next);
      store = makeStore(settings);
      try {
        await store.prune();
        await inspectStore({ acknowledgeOperationalCleanup: 'retention' });
      } catch {
        latchOperationalCleanupFailure('cleanup_failed', null);
      }
    }),
    capture: (capture) => enqueue(async () => {
      if (!capture.authorizationId || denyAllCaptureAuthorizations || revokedCaptureAuthorizations.has(capture.authorizationId)) return null;
      return await captureWithHealth(async () => await store.capture(capture));
    }),
    captureFile: (capture) => enqueue(async () => {
      if (!capture.authorizationId || denyAllCaptureAuthorizations || revokedCaptureAuthorizations.has(capture.authorizationId)) return null;
      if (!settings.enabled || settings.consentVersion !== 1) return null;
      if (capture.direction === 'stt_input' && !settings.captureSttInput) return null;
      if (capture.direction === 'tts_output' && !settings.captureTtsOutput) return null;
      return await captureWithHealth(async () => await store.captureFile(capture));
    }),
    status: () => enqueue(async () => ({
      settings,
      backupPolicy: store.backupPolicy,
      artifacts: await inspectStore(),
      health: projectHealth(),
    })),
    deleteAll: () => enqueue(async () => {
      try {
        await store.deleteAll();
        await inspectStore({ acknowledgeOperationalCleanup: 'delete_all' });
      } catch (error) {
        latchOperationalCleanupFailure('delete_failed', cleanupHealth.ownedEntryCount);
        throw error;
      }
    }),
    resolveArtifactForExport: (artifactId) => enqueue(async () => {
      try {
        return await store.resolveArtifactForExport(artifactId);
      } catch (error) {
        if (error instanceof VoiceDiagnosticCleanupError) {
          latchOperationalCleanupFailure('cleanup_failed', null);
        } else {
          markCleanupRequired('catalog_unreadable', null);
        }
        return null;
      }
    }),
    revokeCaptureAuthorization: (authorizationId) => enqueue(async () => {
      if (denyAllCaptureAuthorizations) return;
      if (revokedCaptureAuthorizations.size >= 4_096) {
        revokedCaptureAuthorizations.clear();
        denyAllCaptureAuthorizations = true;
        return;
      }
      revokedCaptureAuthorizations.add(authorizationId);
    }),
  };
}
