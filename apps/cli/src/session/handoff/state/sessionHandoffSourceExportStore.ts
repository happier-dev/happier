import { lazyZodSchema } from '@happier-dev/protocol/lazyZodSchema';
import { copyFile, lstat, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { join, posix, relative, resolve, sep, win32 } from 'node:path';

import { z } from 'zod/mini';

import { TransferEndpointCandidateSchema } from '@happier-dev/protocol/machines/transfer/transferStream';
import { ExternalActionExecutionAuthorizationV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';
import { sameStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { readPrivateBearerFile, replacePrivateBearerFile } from '@/daemon/privateBearerFile';
import { RequesterWorkAttributionV1Schema } from '@/daemon/lifecycle/requesterWorkAttribution';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';

import type { SessionHandoffAgentBundle } from '../types';
import { writeSessionHandoffAgentBundleArtifact, type SessionHandoffArtifactWriter } from '../agentBundle/file';
import { buildSessionHandoffAgentBundleTransferId } from '../agentBundle/transferPublication';
import { writeTransferPayloadSourceToFile } from '@/machines/transfer/transferPayloadFileSink';
import { disposeTransferPayloadSource, resolveTransferPayloadManifestHash, resolveTransferPayloadSizeBytes } from '@/machines/transfer/transferPayloadSource';
import type { createWorkspaceSyncSeedExport } from '@/workspaces/sync/workspaceSyncSeedTransfer';
import { readSessionHandoffStorageStates } from '../prepare/sessionHandoffPrepareTargetJobStore';

const SOURCE_EXPORT_SCHEMA_VERSION = 1 as const;

const AgentBundleFileSchema = lazyZodSchema(() => z.strictObject({
  transferId: z.string().check(z.minLength(1)),
  filePath: z.string().check(z.minLength(1)),
  sizeBytes: z.number().check(z.int(), z.nonnegative()),
  manifestHash: z.string().check(z.regex(/^sha256:[a-f0-9]{64}$/u)),
  endpointCandidates: z.optional(z.readonly(z.array(TransferEndpointCandidateSchema))),
}));

const SourceExportRecordSchemaV1 = lazyZodSchema(() => z.strictObject({
  t: z.literal('session_handoff_source_export_v1'),
  schemaVersion: z.literal(SOURCE_EXPORT_SCHEMA_VERSION),
  handoffId: z.string().check(z.minLength(1)),
  sessionId: z.optional(z.string().check(z.minLength(1))),
  sourceMachineId: z.optional(z.string().check(z.minLength(1))),
  sourceInstallationId: z.optional(z.string().check(z.minLength(1))),
  targetMachineId: z.optional(z.string().check(z.minLength(1))),
  stateTransfer: z.optional(z.enum(['transfer', 'existing'])),
  exportedAtMs: z.number().check(z.int(), z.nonnegative()),
  acceptedHandoffAuthorization: z.optional(ExternalActionExecutionAuthorizationV1Schema),
  requesterSessionCredentialBinding: z.optional(z.strictObject({ sessionId: z.string().check(z.minLength(1)),
    attribution: RequesterWorkAttributionV1Schema })),
  agentBundle: z.optional(AgentBundleFileSchema),
  workspaceSeed: z.optional(z.strictObject({
    transferId: z.string().check(z.minLength(1)),
    files: z.record(z.string(), AgentBundleFileSchema),
    endpointCandidates: z.optional(z.readonly(z.array(TransferEndpointCandidateSchema))),
  })),
}));
const SourceExportStoredReadSchemaV1 = createStoredReadSchema(SourceExportRecordSchemaV1);

export type SessionHandoffSourceExportRecord = z.infer<typeof SourceExportRecordSchemaV1>;

function assertSafeHandoffId(handoffIdRaw: string): string {
  const handoffId = String(handoffIdRaw ?? '').trim();
  // Keep this conservative: handoff ids become directory names under activeServerDir.
  if (!handoffId || handoffId.length > 200) {
    throw new Error(`Invalid handoffId: ${handoffIdRaw}`);
  }
  if (!/^[A-Za-z0-9._-]+$/.test(handoffId)) {
    throw new Error(`Invalid handoffId: ${handoffIdRaw}`);
  }
  if (handoffId.includes('..')) {
    throw new Error(`Invalid handoffId: ${handoffIdRaw}`);
  }
  return handoffId;
}

function resolveHandoffDirectory(activeServerDir: string, handoffId: string): string {
  const safe = assertSafeHandoffId(handoffId);
  return join(activeServerDir, 'session-handoff', safe);
}

function resolveRecordPath(activeServerDir: string, handoffId: string): string {
  return join(resolveHandoffDirectory(activeServerDir, handoffId), 'source-export.json');
}

function resolveAgentBundleFilePath(activeServerDir: string, handoffId: string): string {
  return join(resolveHandoffDirectory(activeServerDir, handoffId), 'agent-bundle.bin');
}

function resolveReceivedAgentBundleFilePath(activeServerDir: string, handoffId: string): string {
  return join(resolveHandoffDirectory(activeServerDir, handoffId), 'received-agent-bundle.bin');
}

function resolvePathRelativeToActiveServerDir(activeServerDir: string, filePath: string): string {
  const resolvedRoot = resolve(activeServerDir);
  const resolvedFile = resolve(filePath);
  const rel = relative(resolvedRoot, resolvedFile);
  if (rel === '' || posix.isAbsolute(rel) || win32.isAbsolute(rel) || rel.startsWith('..') || rel.includes(`..${sep}`)) {
    // Fail closed: we only persist paths rooted under activeServerDir to avoid escape attacks and
    // to keep the record relocatable across runs.
    throw new Error(`Invalid handoff file path (outside activeServerDir): ${filePath}`);
  }
  return rel;
}

function resolvePersistedPathUnderActiveServerDir(activeServerDir: string, persistedPath: string): string {
  // Persisted paths are stored relative to activeServerDir, but treat the on-disk record as untrusted:
  // ensure the resolved absolute path does not escape activeServerDir before returning it.
  const absPath = resolve(activeServerDir, persistedPath);
  resolvePathRelativeToActiveServerDir(activeServerDir, absPath);
  return absPath;
}

async function atomicWriteJson(filePath: string, payload: unknown): Promise<void> {
  // The accepted Home proof is private custody. Use the existing protection
  // owner for atomic publication and Windows DACLs as well as POSIX permissions.
  await replacePrivateBearerFile({ path: filePath, contents: JSON.stringify(payload) });
}

async function readPersistedSourceExportRecord(
  activeServerDir: string,
  handoffId: string,
): Promise<SessionHandoffSourceExportRecord | null> {
  const recordPath = resolveRecordPath(activeServerDir, handoffId);
  let raw: string;
  try {
    raw = await readPrivateBearerFile(recordPath);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return null;
    }
    throw new Error('Invalid session handoff source export record');
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(raw);
  } catch {
    throw new Error('Invalid session handoff source export record');
  }
  const parsed = SourceExportStoredReadSchemaV1.safeParse(parsedJson);
  if (!parsed.success) {
    throw new Error('Invalid session handoff source export record');
  }
  const record = parsed.data;
  const admission = record.acceptedHandoffAuthorization?.binding.handoffAdmission;
  if (record.acceptedHandoffAuthorization && (record.acceptedHandoffAuthorization.binding.actionId !== 'session.handoff'
    || record.acceptedHandoffAuthorization.binding.handoffContinuation || !admission
    || record.sessionId !== admission.sessionId || record.sourceMachineId !== admission.sourceMachineId
    || record.targetMachineId !== admission.targetMachineId)) throw new Error('Invalid session handoff source export authority');
  const credentialBinding = record.requesterSessionCredentialBinding;
  if (credentialBinding && (credentialBinding.sessionId !== record.sessionId
    || ![record.sourceMachineId, record.targetMachineId].includes(credentialBinding.attribution.machineId)
    || admission && (credentialBinding.attribution.accountId !== record.acceptedHandoffAuthorization!.binding.accountId
      || credentialBinding.attribution.machineId === admission.sourceMachineId
        && credentialBinding.attribution.installationId !== admission.sourceInstallationId
      || credentialBinding.attribution.machineId === admission.targetMachineId
        && credentialBinding.attribution.installationId !== admission.targetInstallationId))) {
    throw new Error('Invalid session handoff requester credential reference');
  }
  return parsed.data;
}

/** Reads the artifact namespace without treating durable job records as transfer bytes. */
export async function readStorageSessionHandoffFacts(input: Readonly<{ activeServerDir: string }>): Promise<readonly Readonly<{
  path: string;
  state: 'closed' | 'in_use' | 'unknown';
}>[]> {
  const root = join(input.activeServerDir, 'session-handoff');
  const rootStat = await lstat(root).catch(() => null);
  if (!rootStat?.isDirectory() || rootStat.isSymbolicLink()) return [];
  const [states, entries] = await Promise.all([
    readSessionHandoffStorageStates(input),
    readdir(root, { withFileTypes: true }),
  ]);
  const exports = createSessionHandoffSourceExportStore(input);
  const candidates: Array<Readonly<{ name: string; path: string }>> = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || entry.name === 'prepare-target-jobs') continue;
    try {
      candidates.push({ name: entry.name, path: resolveHandoffDirectory(input.activeServerDir, entry.name) });
    } catch {
      continue;
    }
  }
  return await Promise.all(candidates.map(async ({ name, path }) => {
    let record: SessionHandoffSourceExportRecord | null;
    try {
      record = await exports.load(name);
    } catch {
      return { path, state: 'unknown' as const };
    }
    // Receivers have a job but no source export. Only actual enumerated artifact
    // directories qualify; corrupt or mismatched source custody remains unknown.
    const state = !record || record.handoffId === name ? states.get(name) ?? 'unknown' : 'unknown';
    return { path, state };
  }));
}

export function createSessionHandoffSourceExportStore(input: Readonly<{ activeServerDir: string; happyHomeDir?: string }>) {
  const activeServerDir = input.activeServerDir;

  return {
    async prepareReceivedAgentBundleFilePath(handoffIdRaw: string): Promise<string> {
      const handoffId = assertSafeHandoffId(handoffIdRaw);
      await mkdir(resolveHandoffDirectory(activeServerDir, handoffId), { recursive: true });
      return resolveReceivedAgentBundleFilePath(activeServerDir, handoffId);
    },

    async load(handoffIdRaw: string): Promise<SessionHandoffSourceExportRecord | null> {
      const handoffId = assertSafeHandoffId(handoffIdRaw);
      const persistedRecord = await readPersistedSourceExportRecord(activeServerDir, handoffId);
      if (!persistedRecord) return null;

      // Rehydrate persisted relative paths to absolute paths under activeServerDir.
      const record = persistedRecord;
      try {
        return {
          ...record,
          ...(record.agentBundle
            ? {
                agentBundle: {
                  ...record.agentBundle,
                  filePath: resolvePersistedPathUnderActiveServerDir(activeServerDir, record.agentBundle.filePath),
                },
              }
            : {}),
          ...(record.workspaceSeed ? { workspaceSeed: { ...record.workspaceSeed,
            files: Object.fromEntries(Object.entries(record.workspaceSeed.files).map(([id, file]) => [id, {
              ...file, filePath: resolvePersistedPathUnderActiveServerDir(activeServerDir, file.filePath),
            }])),
          } } : {}),
        };
      } catch {
        throw new Error('Invalid session handoff source export record');
      }
    },

    async save(record: Readonly<Omit<SessionHandoffSourceExportRecord, 't' | 'schemaVersion'>>): Promise<void> {
      const handoffId = assertSafeHandoffId(record.handoffId);
      const previous = await readPersistedSourceExportRecord(activeServerDir, handoffId);
      const acceptedHandoffAuthorization = record.acceptedHandoffAuthorization ?? previous?.acceptedHandoffAuthorization;
      const requesterSessionCredentialBinding = record.requesterSessionCredentialBinding ?? previous?.requesterSessionCredentialBinding;
      if (requesterSessionCredentialBinding && (requesterSessionCredentialBinding.sessionId !== record.sessionId
        || ![record.sourceMachineId, record.targetMachineId].includes(requesterSessionCredentialBinding.attribution.machineId)
        || previous?.requesterSessionCredentialBinding
          && !sameStrictJsonValue(previous.requesterSessionCredentialBinding, requesterSessionCredentialBinding))) {
        throw new Error('Invalid session handoff requester credential reference');
      }
      if (acceptedHandoffAuthorization) {
        const root = acceptedHandoffAuthorization.binding;
        const admission = root.handoffAdmission;
        if (root.actionId !== 'session.handoff' || root.handoffContinuation || !admission
          || record.sessionId !== admission.sessionId || record.sourceMachineId !== admission.sourceMachineId
          || record.targetMachineId !== admission.targetMachineId
          || previous?.acceptedHandoffAuthorization
            && (!sameStrictJsonValue(previous.acceptedHandoffAuthorization, acceptedHandoffAuthorization)
              || previous.sessionId !== record.sessionId || previous.sourceMachineId !== record.sourceMachineId
              || previous.targetMachineId !== record.targetMachineId)) {
          throw new Error('Invalid session handoff source export authority');
        }
        if (requesterSessionCredentialBinding && (requesterSessionCredentialBinding.attribution.accountId !== root.accountId
          || requesterSessionCredentialBinding.attribution.machineId === admission.sourceMachineId
            && requesterSessionCredentialBinding.attribution.installationId !== admission.sourceInstallationId
          || requesterSessionCredentialBinding.attribution.machineId === admission.targetMachineId
            && requesterSessionCredentialBinding.attribution.installationId !== admission.targetInstallationId)) {
          throw new Error('Invalid session handoff requester credential reference');
        }
      }
      const payload: SessionHandoffSourceExportRecord = {
        t: 'session_handoff_source_export_v1',
        schemaVersion: SOURCE_EXPORT_SCHEMA_VERSION,
        handoffId,
        ...(record.sessionId ? { sessionId: record.sessionId } : {}),
        ...(record.sourceMachineId ? { sourceMachineId: record.sourceMachineId } : {}),
        ...(record.sourceInstallationId ? { sourceInstallationId: record.sourceInstallationId } : {}),
        ...(record.targetMachineId ? { targetMachineId: record.targetMachineId } : {}),
        ...(record.stateTransfer ? { stateTransfer: record.stateTransfer } : {}),
        exportedAtMs: record.exportedAtMs,
        ...(acceptedHandoffAuthorization ? { acceptedHandoffAuthorization } : {}),
        ...(requesterSessionCredentialBinding ? { requesterSessionCredentialBinding } : {}),
        ...(record.workspaceSeed ? { workspaceSeed: { ...record.workspaceSeed,
          files: Object.fromEntries(Object.entries(record.workspaceSeed.files).map(([id, file]) => [id, {
            ...file, filePath: resolvePathRelativeToActiveServerDir(activeServerDir, file.filePath),
          }])),
        } } : {}),
        ...(record.agentBundle
          ? {
              agentBundle: {
                ...record.agentBundle,
                filePath: resolvePathRelativeToActiveServerDir(activeServerDir, record.agentBundle.filePath),
              },
            }
          : {}),
      };

      const parsed = SourceExportRecordSchemaV1.safeParse(payload);
      if (!parsed.success) {
        throw new Error('Invalid session handoff source export record');
      }

      await atomicWriteJson(resolveRecordPath(activeServerDir, handoffId), payload);
    },

    async writeAgentBundleFile(params: Readonly<{
      handoffId: string;
      onProgress?: (progress: Readonly<{ currentBytes: number; totalBytes: number }>) => void;
    }> & (
      Readonly<{ agentBundle: SessionHandoffAgentBundle }>
      | Readonly<{ writeArtifact: SessionHandoffArtifactWriter }>
    )): Promise<z.infer<typeof AgentBundleFileSchema>> {
      const handoffId = assertSafeHandoffId(params.handoffId);
      const directory = resolveHandoffDirectory(activeServerDir, handoffId);
      await mkdir(directory, { recursive: true });
      const filePath = resolveAgentBundleFilePath(activeServerDir, handoffId);
      const artifact = 'writeArtifact' in params ? await params.writeArtifact(filePath, params.onProgress) : await writeSessionHandoffAgentBundleArtifact({
        agentBundle: params.agentBundle,
        filePath,
        ...(params.onProgress ? { onProgress: params.onProgress } : {}),
      });
      return {
        transferId: buildSessionHandoffAgentBundleTransferId(handoffId),
        filePath,
        ...artifact,
      };
    },

    async writeWorkspaceSeedFiles(params: Readonly<{
      handoffId: string;
      transferId: string;
      seed: Awaited<ReturnType<typeof createWorkspaceSyncSeedExport>>;
    }>): Promise<NonNullable<SessionHandoffSourceExportRecord['workspaceSeed']>> {
      const WORKSPACE_SEED_WRITE_CONCURRENCY = 8;
      try {
        const directory = join(resolveHandoffDirectory(activeServerDir, params.handoffId), 'workspace-seed');
        await mkdir(directory, { recursive: true, mode: 0o700 });
        const transferIds = [params.transferId, ...params.seed.blobTransferIds];
        const entries = new Array<Readonly<[string, z.infer<typeof AgentBundleFileSchema>]>>(transferIds.length);
        let nextIndex = 0;
        let firstError: unknown;
        let hasError = false;
        const workerCount = Math.min(WORKSPACE_SEED_WRITE_CONCURRENCY, transferIds.length);
        await Promise.all(Array.from({ length: workerCount }, async () => {
          while (!hasError) {
            const index = nextIndex++;
            if (index >= transferIds.length) return;
            const transferId = transferIds[index]!;
            let blob: Awaited<ReturnType<typeof params.seed.onDemandScope.resolvePayloadSourceOnOpen>> | undefined;
            try {
              if (transferId !== params.transferId) {
                blob = await params.seed.onDemandScope.resolvePayloadSourceOnOpen({ transferId, requestBody: undefined });
              }
              const source = blob ?? params.seed.payloadSource;
              const filePath = join(directory, createHash('sha256').update(transferId).digest('hex'));
              if (source.kind === 'buffer') await writeFile(filePath, source.payload, { mode: 0o600 });
              else if (source.kind === 'native') await writeTransferPayloadSourceToFile({ source, destinationPath: filePath });
              else await copyFile(source.filePath, filePath);
              const sizeBytes = await resolveTransferPayloadSizeBytes(source);
              const manifestHash = await resolveTransferPayloadManifestHash(source);
              entries[index] = [transferId, { transferId, filePath, sizeBytes, manifestHash }];
            } catch (error) {
              if (!hasError) {
                hasError = true;
                firstError = error;
              }
            } finally {
              if (blob) await disposeTransferPayloadSource(blob)
                .catch(() => logger.warnLocalFile('[Session handoff] Workspace blob cleanup failed'));
            }
          }
        }));
        if (hasError) throw firstError;
        return { transferId: params.transferId, files: Object.fromEntries(entries) };
      } finally {
        // The manifest owns shared staging that any blob writer may still need.
        await disposeTransferPayloadSource(params.seed.payloadSource)
          .catch(() => logger.warnLocalFile('[Session handoff] Workspace seed cleanup failed'));
      }
    },

    async releaseTransferFiles(handoffIdRaw: string, options?: Readonly<{ preserveRequesterSessionCustody?: boolean }>): Promise<void> {
      const handoffId = assertSafeHandoffId(handoffIdRaw);
      const record = await readPersistedSourceExportRecord(activeServerDir, handoffId);
      if (record?.requesterSessionCredentialBinding && !options?.preserveRequesterSessionCustody
        && record.sourceMachineId !== record.targetMachineId) {
        const { retireRequesterSessionCredentialCustody } = await import('@/daemon/sessionEncryption/requesterSessionCredentials');
        if (!await retireRequesterSessionCredentialCustody({ happyHomeDir: input.happyHomeDir ?? configuration.happyHomeDir,
          ...record.requesterSessionCredentialBinding })) throw new Error('Session handoff requester credential release failed');
      }
      if (record?.agentBundle || record?.workspaceSeed || record?.requesterSessionCredentialBinding) {
        const { agentBundle: _releasedAgentBundle, workspaceSeed: _releasedWorkspaceSeed,
          requesterSessionCredentialBinding: _releasedRequesterCredentialBinding, ...durableRecord } = record;
        await atomicWriteJson(resolveRecordPath(activeServerDir, handoffId), durableRecord);
      }
      await Promise.all([
        rm(resolveAgentBundleFilePath(activeServerDir, handoffId), { force: true }),
        rm(resolveReceivedAgentBundleFilePath(activeServerDir, handoffId), { force: true }),
        rm(join(resolveHandoffDirectory(activeServerDir, handoffId), 'workspace-seed'), { recursive: true, force: true }),
      ]);
    },

  };
}

/** The terminal RPC result survives cleanup; the store keeps its retryable record. */
export async function releaseSettledSessionHandoffExport(input: Readonly<{
  sourceExportStore: Pick<ReturnType<typeof createSessionHandoffSourceExportStore>, 'releaseTransferFiles'>;
  handoffId: string;
  clearHandoffExport?: (transferId: string) => void;
  preserveRequesterSessionCustody: boolean;
}>) {
  try {
    input.clearHandoffExport?.(buildSessionHandoffAgentBundleTransferId(input.handoffId));
    await input.sourceExportStore.releaseTransferFiles(input.handoffId, {
      preserveRequesterSessionCustody: input.preserveRequesterSessionCustody,
    });
    return {};
  } catch {
    const message = 'Could not release the session handoff transfer files or credentials.';
    logger.warnLocalFile('[Session handoff] ' + message);
    return { warning: { code: 'source_cleanup_failed', message } };
  }
}
