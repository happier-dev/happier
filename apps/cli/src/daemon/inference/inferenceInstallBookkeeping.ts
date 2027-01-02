import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR, DAEMON_VOICE_INFERENCE_INSTALL_CANCELLED_ERROR } from '@happier-dev/protocol/daemon/voiceInference';

export type InferenceInstallProgress = Readonly<{
  phase: 'queued' | 'downloading' | 'verifying' | 'installing' | 'complete' | 'error';
  progress: number;
  bytesDownloaded?: number | null;
  totalBytes?: number | null;
  message?: string | null;
}>;

export type InstalledInferenceModel = Readonly<{
  modelId: string;
  state: 'not_installed' | 'installing' | 'installed' | 'error';
  version: string | null;
  manifestHash: string | null;
  kind: string | null;
  model: string | null;
  updatedAtMs: number;
  progress: InferenceInstallProgress | null;
  lastError: string | null;
  /** A retained artifact failed validation, independently of the latest attempt. */
  artifactRejected?: true;
}>;

type PersistedInstallState = Readonly<{
  modelsById: Record<string, InstalledInferenceModel>;
}>;

const INFERENCE_INSTALL_FAILED_DIAGNOSTIC = 'inference_install_failed';
export const INFERENCE_INSTALL_INTERRUPTED_DIAGNOSTIC = 'inference_install_interrupted';

function sanitizeInferenceInstallDiagnostic(value: string): string {
  return value === 'model_pack_sha256_mismatch'
    || value === DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR
    || value === INFERENCE_INSTALL_INTERRUPTED_DIAGNOSTIC
    || value === DAEMON_VOICE_INFERENCE_INSTALL_CANCELLED_ERROR
    ? value
    : INFERENCE_INSTALL_FAILED_DIAGNOSTIC;
}

function sanitizePersistedInstallModel(model: InstalledInferenceModel): InstalledInferenceModel {
  const progress = model.progress;
  const sanitizedProgress = progress && progress.message
    ? {
        ...progress,
        message: progress.phase === 'error'
          ? sanitizeInferenceInstallDiagnostic(progress.message)
          : null,
      }
    : progress;
  return {
    ...model,
    progress: sanitizedProgress,
    lastError: model.lastError
      ? sanitizeInferenceInstallDiagnostic(model.lastError)
      : null,
    artifactRejected: model.artifactRejected === true
      || (model.state === 'error' && model.lastError === INFERENCE_INSTALL_INTERRUPTED_DIAGNOSTIC)
      ? true
      : undefined,
  };
}

export type InferenceInstallBookkeeping = Readonly<{
  recover: () => Promise<void>;
  list: () => Promise<InstalledInferenceModel[]>;
  subscribeToModelChanges: (listener: (modelId: string) => void) => () => void;
  install: (params: Readonly<{
    modelId: string;
    version: string;
    manifestHash: string;
    kind?: string | null;
    model?: string | null;
    /** The requester's cancel signal; an install it aborted is recorded as cancelled, not failed. */
    cancelSignal?: AbortSignal | null;
    performInstall: (reportProgress: (progress: InferenceInstallProgress) => Promise<void>) => Promise<void>;
  }>) => Promise<void>;
  rejectArtifact: (modelId: string) => Promise<void>;
  remove: (modelId: string) => Promise<void>;
  status: (modelId: string) => Promise<InstalledInferenceModel>;
}>;

/** Coalesce progress-only writes while persisting phase transitions immediately. */
export const INFERENCE_INSTALL_PROGRESS_PERSISTENCE_INTERVAL_MS = 750;

function createDefaultInstalledModel(modelId: string): InstalledInferenceModel {
  return {
    modelId,
    state: 'not_installed',
    version: null,
    manifestHash: null,
    kind: null,
    model: null,
    updatedAtMs: 0,
    progress: null,
    lastError: null,
  };
}

export function createInferenceInstallBookkeeping(params: Readonly<{
  stateFilePath: string;
  now?: () => number;
  readStateFile?: (filePath: string) => Promise<string>;
  writeStateFile?: (filePath: string, contents: string) => Promise<void>;
  ensureParentDir?: (filePath: string) => Promise<void>;
  /** Zero persists every progress update immediately. */
  progressPersistenceIntervalMs?: number;
  /**
   * Recovery-only integrity decision for an install owned by a predecessor
   * process. The caller supplies the existing artifact verifier; bookkeeping
   * remains the sole owner of the durable presentation state.
   */
  verifyInterruptedInstall?: (
    model: InstalledInferenceModel,
  ) => Promise<'installed' | 'interrupted'>;
}>): InferenceInstallBookkeeping {
  const now = params.now ?? (() => Date.now());
  const readStateFile = params.readStateFile ?? (async (filePath: string) => await readFile(filePath, 'utf8'));
  const writeStateFile = params.writeStateFile ?? (async (filePath: string, contents: string) => {
    await writeFile(filePath, contents, 'utf8');
  });
  const ensureParentDir = params.ensureParentDir ?? (async (filePath: string) => {
    await mkdir(dirname(filePath), { recursive: true });
  });

  const listeners = new Set<(modelId: string) => void>();

  let initializationPromise: Promise<void> | null = null;
  let recoveryPromise: Promise<void> | undefined;
  let shouldRewriteSanitizedState = false;
  let state: PersistedInstallState = { modelsById: {} };
  let stateWriteTail = Promise.resolve();

  async function ensureLoaded(): Promise<void> {
    initializationPromise ??= (async () => {
      try {
        const contents = await readStateFile(params.stateFilePath);
        const parsed = JSON.parse(contents);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && parsed.modelsById && typeof parsed.modelsById === 'object') {
          const persistedModels = parsed.modelsById as Record<string, InstalledInferenceModel>;
          state = {
            modelsById: Object.fromEntries(
              Object.entries(persistedModels).map(([modelId, model]) => [
                modelId,
                sanitizePersistedInstallModel(model),
              ]),
            ),
          };
          shouldRewriteSanitizedState = JSON.stringify(state.modelsById) !== JSON.stringify(persistedModels);
        }
      } catch {
        state = { modelsById: {} };
      }
    })();
    await initializationPromise;
  }

  function publishModelChange(modelId: string): void {
    for (const listener of listeners) listener(modelId);
  }

  function recover(): Promise<void> {
    return recoveryPromise ??= (async () => {
      await ensureLoaded();
      const changedModelIds: string[] = [];
      const { verifyInterruptedInstall } = params;
      if (verifyInterruptedInstall) {
        const reconciledEntries = await Promise.all(
          Object.entries(state.modelsById).map(async ([modelId, model]) => {
            if (model.state !== 'installing') return [modelId, model] as const;
            changedModelIds.push(modelId);
            let outcome: 'installed' | 'interrupted' = 'interrupted';
            try {
              outcome = await verifyInterruptedInstall(model);
            } catch {
              // Verification failure is the bounded interrupted outcome. The
              // original provider/filesystem prose must not cross this owner.
            }
            const reconciled: InstalledInferenceModel = outcome === 'installed'
              ? {
                  ...model,
                  state: 'installed',
                  updatedAtMs: now(),
                  progress: { phase: 'complete', progress: 1 },
                  lastError: null,
                  artifactRejected: undefined,
                }
              : {
                  ...model,
                  state: 'error',
                  updatedAtMs: now(),
                  progress: {
                    phase: 'error',
                    progress: 1,
                    message: INFERENCE_INSTALL_INTERRUPTED_DIAGNOSTIC,
                  },
                  lastError: INFERENCE_INSTALL_INTERRUPTED_DIAGNOSTIC,
                  artifactRejected: true,
                };
            return [modelId, reconciled] as const;
          }),
        );
        if (changedModelIds.length > 0) state = { modelsById: Object.fromEntries(reconciledEntries) };
      }
      if (shouldRewriteSanitizedState || changedModelIds.length > 0) {
        try {
          await save();
        } catch {
          // A read-only legacy file can still supply sanitized status.
          return;
        }
        for (const modelId of changedModelIds) publishModelChange(modelId);
      }
    })();
  }

  function save(): Promise<void> {
    // All models share this file. Serialize its writes at the owner of the file.
    const snapshot = state;
    const write = stateWriteTail.then(async () => {
      await ensureParentDir(params.stateFilePath);
      await writeStateFile(params.stateFilePath, JSON.stringify(snapshot));
    });
    stateWriteTail = write.catch(() => {});
    return write;
  }

  function readModel(modelId: string): InstalledInferenceModel {
    return state.modelsById[modelId] ?? createDefaultInstalledModel(modelId);
  }

  async function writeModel(model: InstalledInferenceModel): Promise<void> {
    const stored = state.modelsById[model.modelId];
    if (stored && isDeepStrictEqual(stored, model)) {
      return;
    }
    const previous = stored ?? createDefaultInstalledModel(model.modelId);
    state = {
      modelsById: {
        ...state.modelsById,
        [model.modelId]: model,
      },
    };
    await save();
    if (previous.state !== model.state || !isDeepStrictEqual(previous.progress, model.progress)) {
      publishModelChange(model.modelId);
    }
  }

  return {
    recover,
    subscribeToModelChanges: (listener) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    list: async () => {
      await ensureLoaded();
      return Object.values(state.modelsById);
    },
    install: async ({ modelId, version, manifestHash, kind = null, model = null, cancelSignal, performInstall }) => {
      await recover();
      const previousModel = readModel(modelId);
      const preserveInstalledIdentity =
        previousModel.version !== null
        && previousModel.manifestHash !== null;
      let acceptingInstallerProgress = true;
      let pendingProgressWrite = Promise.resolve();
      let progressWriteFailed = false;
      let progressWriteError: unknown;
      const progressPersistenceIntervalMs = Math.max(0, Math.trunc(params.progressPersistenceIntervalMs ?? 0));
      let pendingProgress: InferenceInstallProgress | null = null;
      let progressTimer: ReturnType<typeof setTimeout> | null = null;
      let lastScheduledPhase: InferenceInstallProgress['phase'] | null = null;

      const persistProgress = (progress: InferenceInstallProgress): Promise<void> => {
        const publicProgress = progress.message
          ? {
              ...progress,
              message: progress.phase === 'error'
                ? sanitizeInferenceInstallDiagnostic(progress.message)
                : null,
            }
            : progress;
        pendingProgressWrite = writeModel({
          modelId,
          state: publicProgress.phase === 'error' ? 'error' : publicProgress.phase === 'complete' ? 'installed' : 'installing',
          version:
            publicProgress.phase === 'complete' || !preserveInstalledIdentity
              ? version
              : previousModel.version,
          manifestHash:
            publicProgress.phase === 'complete' || !preserveInstalledIdentity
              ? manifestHash
              : previousModel.manifestHash,
          kind: kind ?? previousModel.kind,
          model: model ?? previousModel.model,
          updatedAtMs: now(),
          progress: publicProgress,
          lastError: publicProgress.phase === 'error' ? publicProgress.message ?? null : null,
          artifactRejected: publicProgress.phase === 'complete' ? undefined : previousModel.artifactRejected,
        }).catch(error => {
          if (!progressWriteFailed) {
            progressWriteFailed = true;
            progressWriteError = error;
          }
        });
        return pendingProgressWrite;
      };

      const throwIfProgressWriteFailed = (): void => {
        if (progressWriteFailed) {
          throw progressWriteError;
        }
      };

      const clearProgressTimer = (): void => {
        if (progressTimer !== null) {
          clearTimeout(progressTimer);
          progressTimer = null;
        }
      };

      const flushPendingProgress = async (): Promise<void> => {
        clearProgressTimer();
        const latest = pendingProgress;
        pendingProgress = null;
        if (latest) await persistProgress(latest);
      };

      const reportProgress = async (progress: InferenceInstallProgress): Promise<void> => {
        if (!acceptingInstallerProgress) {
          return;
        }
        const phaseTransition = progress.phase !== lastScheduledPhase;
        lastScheduledPhase = progress.phase;
        if (progressPersistenceIntervalMs === 0 || phaseTransition) {
          pendingProgress = null;
          clearProgressTimer();
          await persistProgress(progress);
          return;
        }
        pendingProgress = progress;
        if (progressTimer === null) {
          progressTimer = setTimeout(() => {
            progressTimer = null;
            const latest = pendingProgress;
            pendingProgress = null;
            if (latest && acceptingInstallerProgress) void persistProgress(latest);
          }, progressPersistenceIntervalMs);
          progressTimer.unref?.();
        }
      };

      await reportProgress({ phase: 'queued', progress: 0 });
      throwIfProgressWriteFailed();
      try {
        await performInstall(reportProgress);
        await flushPendingProgress();
        await pendingProgressWrite;
        throwIfProgressWriteFailed();
        acceptingInstallerProgress = false;
        await persistProgress({ phase: 'complete', progress: 1 });
        throwIfProgressWriteFailed();
      } catch (error) {
        acceptingInstallerProgress = false;
        pendingProgress = null;
        clearProgressTimer();
        const progressWriteErrorBeforeTerminal = progressWriteError;
        await persistProgress({
          phase: 'error',
          progress: 1,
          // Installer/runtime failures can contain provider prose, local paths, or
          // credential material. Keep the original error for internal control flow,
          // but persist and project only the bounded host-owned public taxonomy.
          message: cancelSignal?.aborted
            ? DAEMON_VOICE_INFERENCE_INSTALL_CANCELLED_ERROR
            : error instanceof Error ? error.message : INFERENCE_INSTALL_FAILED_DIAGNOSTIC,
        });
        if (progressWriteError !== progressWriteErrorBeforeTerminal) {
          throw progressWriteError;
        }
        throw error;
      }
    },
    rejectArtifact: async (modelId) => {
      await ensureLoaded();
      const model = readModel(modelId);
      await writeModel({
        ...model,
        state: 'error',
        artifactRejected: true,
        lastError: DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR,
        progress: { phase: 'error', progress: 1, message: DAEMON_INFERENCE_INSTALL_INCOMPLETE_ERROR },
        updatedAtMs: now(),
      });
    },
    remove: async (modelId) => {
      await recover();
      const next = { ...state.modelsById };
      delete next[modelId];
      state = { modelsById: next };
      await save();
      publishModelChange(modelId);
    },
    status: async (modelId) => {
      await ensureLoaded();
      return readModel(modelId);
    },
  };
}
