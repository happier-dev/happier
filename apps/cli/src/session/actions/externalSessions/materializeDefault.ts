import { createHash } from 'node:crypto';

import { EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1 } from '@happier-dev/protocol/sessions/external/operationV1';
import { pluginSourceCustodyV1Equal } from '@happier-dev/protocol/plugins/runtime/sourceCustody';
import { readNonAuthoritativeLinkedExternalSessionV1FromMetadata } from '@happier-dev/protocol/sessions/external/linked-metadata';
import type { ExternalSessionOperationRecordV1, ExternalSessionOperationSocketCommandV1, ExternalSessionOperationSocketResponseV1, ExternalSessionRequiredItemDiagnosticV1, ExternalSessionRequiredItemFailuresV1, ExternalSessionTranscriptRawMessageV1 } from '@happier-dev/protocol';

import {
  ExternalSessionHistoricalImportRequiredItemError,
  prepareExternalSessionHistoricalImportItem,
  readExternalSessionHistoricalImportStagedItem,
  resolveExternalSessionHistoricalImportCryptoContext,
  stageExternalSessionHistoricalImportItem,
  validateExternalSessionHistoricalImportStagedItem,
} from '@/api/session/external/import/importExternalSessionTranscript';
import {
  loadLinkedExternalSession,
  type LoadedLinkedExternalSession,
} from '@/api/session/external/takeover/loadLinkedExternalSession';
import type { StoredCredentials } from '@/persistence';
import type { ExternalSessionOperationExclusion } from '@/session/external/operationExclusion';
import type {
  ExternalSessionTranscriptReadAfter,
  ExternalSessionTranscriptPage,
} from '@/session/external/providerOps';
import {
  createExternalSessionOperationPrivateStagingStore,
} from '@/session/external/staging/operationPrivateStaging';
import { garbageCollectUncommittedSessionMedia } from '@/session/media/garbageCollect';

import {
  createExternalSessionMaterializeActionExecutor,
  ExternalSessionMaterializeSourceInterruptionError,
  type ExternalSessionMaterializeActionExecutor,
  type ExternalSessionMaterializeAccountAdmission,
  type ExternalSessionMaterializeSourceAdmission,
} from './materializeAction';
import {
  assertExternalSessionOperationProgressCanBeSelected,
  convergeExternalSessionOperationProgressProjection,
  publishExternalSessionOperationProgress,
  settlePriorTerminalExternalSessionOperationProgressProjections,
} from './operationProgressPublisher';
import {
  readExternalSessionOperationRecord,
  captureExternalSessionOperationAccountAdmission,
  type ExternalSessionOperationAccountScope,
} from './operationRecordStore';
import { resolveOccurrenceBoundExternalSessionFollowSurface } from './providerOpsResolution';
import { preservesExternalSessionSourceIdentity } from '@/session/external/sourceIdentity';

const MAX_CAPTURE_PAGES = 10_000;
const CAPTURE_MAX_ITEMS = 200;
const CAPTURE_MAX_BYTES = 512 * 1024;

// Continuation pages may omit the optional source tail. Read-after and final
// validation still verify the captured boundary after paging.
function preservesCapturedTranscriptTail(
  page: ExternalSessionTranscriptPage,
  capturedTail: string | null,
  pageIndex: number,
) {
  return (!page.truncated || hasRequiredTranscriptDiagnostics(page))
    && (page.tailCursor === capturedTail || (pageIndex > 0 && page.tailCursor === null));
}

function hasRequiredTranscriptDiagnostics(page: ExternalSessionTranscriptPage): boolean {
  return page.diagnostics?.some((diagnostic) => diagnostic.severity === 'required') === true;
}

type MaterializeRequest =
  | Extract<ExternalSessionOperationRecordV1['request'], { plan: 'materialize' }>
  | (
    Extract<ExternalSessionOperationRecordV1['request'], { plan: 'takeover' }>
    & Readonly<{ targetStorageMode: 'persisted' }>
  );

function resolveHistoricalImportWorkingDirectory(input: Readonly<{
  request: MaterializeRequest;
  linked: LoadedLinkedExternalSession;
  persistedTakeoverWorkingDirectory?: string;
}>): string | null {
  return input.request.plan === 'takeover'
    ? input.persistedTakeoverWorkingDirectory ?? null
    : input.linked.sessionPath;
}

function sourceIdentity(linked: LoadedLinkedExternalSession): string {
  return JSON.stringify({
    agentId: linked.agentId,
    remoteSessionId: linked.remoteSessionId,
    source: linked.source,
  });
}

async function resolveMaterializeSourceReadRoots(input: Readonly<{
  linked: LoadedLinkedExternalSession;
  providerOps: Awaited<
    ReturnType<typeof resolveOccurrenceBoundExternalSessionFollowSurface>
  >['providerOps'];
}>): Promise<readonly string[]> {
  if (!input.providerOps.validateSource) return [];
  const validated = await input.providerOps.validateSource({
    source: input.linked.source,
    env: process.env,
  });
  if (!validated.ok) {
    throw new ExternalSessionMaterializeSourceInterruptionError(
      'source_unavailable',
      'External session source cannot provide current transcript-media evidence.',
    );
  }
  if (
    !preservesExternalSessionSourceIdentity(input.linked.source, validated.source)
    || !preservesExternalSessionSourceIdentity(validated.source, input.linked.source)
  ) {
    throw new ExternalSessionMaterializeSourceInterruptionError(
      'source_changed',
      'External session source changed while resolving transcript-media evidence.',
    );
  }
  return validated.transcriptMediaReadRoots ?? [];
}

async function admitMaterializeSource(
  request: MaterializeRequest,
  credentials: StoredCredentials,
): Promise<ExternalSessionMaterializeSourceAdmission> {
  const loaded = await loadLinkedExternalSession({
    credentials,
    sessionId: request.sessionId,
    machineId: request.source.machineId,
  }).catch(() => null);
  if (!loaded?.ok) {
    throw new ExternalSessionMaterializeSourceInterruptionError(
      'source_unavailable',
      'External session source is unavailable.',
    );
  }
  const persisted = readNonAuthoritativeLinkedExternalSessionV1FromMetadata(loaded.session.metadata);
  if (
    !persisted
    || loaded.session.remoteSessionId !== request.source.remoteSessionId
    || loaded.session.linkGeneration !== request.source.linkGeneration
    || JSON.stringify(persisted.qualifiedIdentity) !== JSON.stringify(request.source.qualifiedIdentity)
  ) {
    throw new ExternalSessionMaterializeSourceInterruptionError(
      'source_changed',
      'External session source identity changed during materialization.',
    );
  }
  return { credentials, linked: loaded.session };
}

async function readTranscriptPage(
  read: () => Promise<ExternalSessionTranscriptPage>,
): Promise<ExternalSessionTranscriptPage> {
  try {
    return await read();
  } catch {
    throw new ExternalSessionMaterializeSourceInterruptionError(
      'source_unavailable',
      'External session transcript source could not be read.',
    );
  }
}

function groupId(pageIndex: number, cursor: string | undefined): string {
  const cursorKey = createHash('sha256')
    .update(cursor ?? 'initial', 'utf8')
    .digest('hex')
    .slice(0, 16);
  return `historical-page:${pageIndex}:${cursorKey}`;
}

function captureKey(
  request: Pick<MaterializeRequest, 'sessionId' | 'idempotencyKey'>,
  accountScope?: ExternalSessionOperationAccountScope,
): string {
  return JSON.stringify({
    accountSubject: accountScope?.accountSubject ?? null,
    sessionId: request.sessionId,
    idempotencyKey: request.idempotencyKey,
  });
}

function revisionForTail(identity: string, tailCursor: string | null): string {
  return tailCursor ?? `empty:${createHash('sha256').update(identity, 'utf8').digest('hex')}`;
}

function requireContinuousReadAfter(
  result: ExternalSessionTranscriptReadAfter,
  currentCursor: string,
): Readonly<{
  items: readonly ExternalSessionTranscriptRawMessageV1[];
  nextCursor: string;
  diagnostics: readonly Readonly<{
    code: string;
    count: number;
    positions: readonly number[];
  }>[];
}> {
  if (result.outcome === 'read_failed') {
    const required = result.diagnostics?.filter((diagnostic) => diagnostic.severity === 'required');
    if (required?.length) return { items: [], nextCursor: currentCursor, diagnostics: required };
  }
  switch (result.outcome) {
    case 'advanced':
      return {
        items: result.items,
        nextCursor: result.nextCursor,
        diagnostics: result.diagnostics ?? [],
      };
    case 'already_current':
      return {
        items: [],
        nextCursor: currentCursor,
        diagnostics: [],
      };
    case 'gap_or_cursor_expired':
    case 'source_replaced':
      throw new ExternalSessionMaterializeSourceInterruptionError(
        'source_changed',
        'External session transcript continuity was replaced during materialization.',
      );
    case 'read_failed':
      throw new ExternalSessionMaterializeSourceInterruptionError(
        'read_failed',
        'External session transcript read failed during materialization.',
      );
    case 'source_unavailable':
      throw new ExternalSessionMaterializeSourceInterruptionError(
        'source_unavailable',
        'External session transcript source could not be read during materialization.',
      );
  }
}

function requiredItemFailuresFromTranscriptDiagnostics(input: Readonly<{
  diagnostics: readonly Readonly<{
    code: string;
    count: number;
    positions: readonly number[];
  }>[];
  sourceGeneration: string;
  sourcePageIndex: number;
}>): ExternalSessionRequiredItemFailuresV1 {
  let total = 0;
  let diagnosticsTruncated = false;
  const diagnostics: ExternalSessionRequiredItemDiagnosticV1[] = [];
  for (const diagnostic of input.diagnostics) {
    if (diagnostic.code === 'non_transcript_record_skipped') continue;
    total += diagnostic.count;
    diagnosticsTruncated ||= diagnostic.positions.length < diagnostic.count;
    for (const position of diagnostic.positions) {
      if (diagnostics.length < EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1) {
        diagnostics.push({
          category: 'record',
          sourceGeneration: input.sourceGeneration,
          sourcePageIndex: input.sourcePageIndex,
          sourceItemIndex: position,
        });
      } else {
        diagnosticsTruncated = true;
      }
    }
  }
  return {
    total,
    record: total,
    media: 0,
    conversion: 0,
    diagnosticsTruncated,
    diagnostics,
  };
}

function mergeRequiredItemFailures(
  first: ExternalSessionRequiredItemFailuresV1,
  second: ExternalSessionRequiredItemFailuresV1,
): ExternalSessionRequiredItemFailuresV1 {
  const diagnostics = [
    ...(first.diagnostics ?? []),
    ...(second.diagnostics ?? []),
  ];
  return {
    total: first.total + second.total,
    record: first.record + second.record,
    media: first.media + second.media,
    conversion: first.conversion + second.conversion,
    diagnosticsTruncated:
      first.diagnosticsTruncated
      || second.diagnosticsTruncated
      || diagnostics.length > EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1,
    diagnostics: diagnostics.slice(0, EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1),
  };
}

type MaterializeCaptureStart = ExternalSessionMaterializeSourceAdmission & Readonly<{
  resolved: Awaited<ReturnType<typeof resolveOccurrenceBoundExternalSessionFollowSurface>>;
  sourceReadRoots: readonly string[];
  firstPage: ExternalSessionTranscriptPage;
  sourceIdentity: string;
  capturedTailCursor: string | null;
}>;

async function stageRequiredHistoricalItems(input: Readonly<{
  transcriptItems: readonly ExternalSessionTranscriptRawMessageV1[];
  workingDirectory: string | null;
  sourceReadRoots: readonly string[];
  sourceGeneration: string;
  sourcePageIndex: number;
}>): Promise<Readonly<{
  items: readonly unknown[];
  requiredItemFailures: ExternalSessionRequiredItemFailuresV1;
}>> {
  const items: unknown[] = [];
  const requiredItemFailures = {
    total: 0,
    record: 0,
    media: 0,
    conversion: 0,
    diagnosticsTruncated: false,
    diagnostics: [] as ExternalSessionRequiredItemDiagnosticV1[],
  };
  for (const [sourceItemIndex, transcriptItem] of input.transcriptItems.entries()) {
    try {
      items.push(await stageExternalSessionHistoricalImportItem({
        item: transcriptItem,
        workingDirectory: input.workingDirectory,
        sourceReadRoots: input.sourceReadRoots,
      }));
    } catch (error) {
      if (!(error instanceof ExternalSessionHistoricalImportRequiredItemError)) throw error;
      requiredItemFailures.total += 1;
      requiredItemFailures[error.category] += 1;
      if (
        requiredItemFailures.diagnostics
        && requiredItemFailures.diagnostics.length
          < EXTERNAL_SESSION_REQUIRED_ITEM_DIAGNOSTIC_CAP_V1
      ) {
        requiredItemFailures.diagnostics.push({
          category: error.category,
          sourceGeneration: input.sourceGeneration,
          sourcePageIndex: input.sourcePageIndex,
          sourceItemIndex,
        });
      } else {
        requiredItemFailures.diagnosticsTruncated = true;
      }
    }
  }
  return {
    items,
    requiredItemFailures,
  };
}

export function createDefaultExternalSessionMaterializeActionExecutor(input: Readonly<{
  activeServerDir: string;
  /** Pinned authenticated Account scope from operation admission, if available. */
  accountScope?: ExternalSessionOperationAccountScope;
  operationExclusion: ExternalSessionOperationExclusion;
  sendHistoricalCommand(
    command: ExternalSessionOperationSocketCommandV1,
  ): Promise<ExternalSessionOperationSocketResponseV1>;
  publishProgress?: NonNullable<
    Parameters<typeof createExternalSessionMaterializeActionExecutor>[0]['publishProgress']
  >;
  validateProgressSelection?: NonNullable<
    Parameters<typeof createExternalSessionMaterializeActionExecutor>[0]['validateProgressSelection']
  >;
  preparePersistedTakeover?: NonNullable<
    Parameters<
      typeof createExternalSessionMaterializeActionExecutor
    >[0]['preparePersistedTakeover']
  >;
}>): ExternalSessionMaterializeActionExecutor {
  const staging = createExternalSessionOperationPrivateStagingStore({
    activeServerDir: input.activeServerDir,
    ...(input.accountScope ? { accountScope: input.accountScope } : {}),
    limits: {
      perOperation: {
        maxItems: 100_000,
        maxBytes: 512 * 1024 * 1024,
      },
      aggregate: {
        maxItems: 500_000,
        maxBytes: 2 * 1024 * 1024 * 1024,
      },
    },
  });
  const captureStarts = new Map<string, MaterializeCaptureStart>();

  // This is the existing active source capture, released by the executor's
  // operation lifetime. Every bounded phase uses its admitted Account/source.
  const captureSource = async (
    request: MaterializeRequest,
    admission?: ExternalSessionMaterializeSourceAdmission,
    accountScope: ExternalSessionOperationAccountScope | undefined = admission?.accountScope ?? input.accountScope,
  ): Promise<MaterializeCaptureStart> => {
    const existing = captureStarts.get(captureKey(request, accountScope));
    if (existing) return existing;
    if (!admission) throw new Error('external_session_capture_boundary_unavailable');
    const admitted = admission;
    const { linked } = admitted;
    const resolved = await resolveOccurrenceBoundExternalSessionFollowSurface(
      linked.agentId,
      request.source.linkGeneration,
    );
    if (!pluginSourceCustodyV1Equal(resolved.sourceCustody, request.source.sourceCustody)) {
      throw new Error('external_session_source_custody_replaced');
    }
    if (!resolved.providerOps.pageTranscript) {
      throw new Error('external_session_transcript_page_unavailable');
    }
    const sourceReadRoots = await resolveMaterializeSourceReadRoots({
      linked,
      providerOps: resolved.providerOps,
    });
    const firstPage = await readTranscriptPage(() => resolved.providerOps.pageTranscript!({
      source: linked.source,
      remoteSessionId: linked.remoteSessionId,
      direction: 'older',
      maxBytes: CAPTURE_MAX_BYTES,
      maxItems: CAPTURE_MAX_ITEMS,
    }));
    if (firstPage.truncated && !hasRequiredTranscriptDiagnostics(firstPage)) {
      throw new Error('external_session_transcript_capture_truncated');
    }
    const capture = {
      ...admitted,
      resolved,
      sourceReadRoots,
      firstPage,
      sourceIdentity: sourceIdentity(linked),
      capturedTailCursor: firstPage.tailCursor,
    };
    captureStarts.set(captureKey(request, accountScope), capture);
    return capture;
  };

  return createExternalSessionMaterializeActionExecutor({
    activeServerDir: input.activeServerDir,
    ...(input.accountScope ? { accountScope: input.accountScope } : {}),
    captureAccount: async (): Promise<ExternalSessionMaterializeAccountAdmission> => {
      const admission = await captureExternalSessionOperationAccountAdmission(input.activeServerDir);
      if (!admission) {
        throw new ExternalSessionMaterializeSourceInterruptionError(
          'source_unavailable',
          'External session credentials are unavailable.',
        );
      }
      return input.accountScope ? { ...admission, accountScope: input.accountScope } : admission;
    },
    admitSource: async (request, account) => ({
      ...await admitMaterializeSource(request, account.credentials),
      ...(account.accountScope ? { accountScope: account.accountScope } : {}),
    }),
    getSourceAdmission: (request, accountScope = input.accountScope) => captureStarts.get(captureKey(request, accountScope)),
    operationExclusion: input.operationExclusion,
    staging,
    createStagedItemPreparationPhase: async (
      request,
      mode,
      persistedTakeoverWorkingDirectory,
      operationId,
      accountScope,
    ) => {
      const phaseSnapshot = await captureSource(request, undefined, accountScope);
      let phaseCryptoContext: ReturnType<typeof resolveExternalSessionHistoricalImportCryptoContext> | undefined;
      const getPhaseCryptoContext = () => {
        if (!phaseCryptoContext) {
          phaseCryptoContext = resolveExternalSessionHistoricalImportCryptoContext({
            rawSession: phaseSnapshot.linked.rawSession,
            credentials: phaseSnapshot.credentials,
          });
        }
        return phaseCryptoContext;
      };
      return Object.freeze({
        prepareStagedItem: async (value: unknown) => {
          const staged = readExternalSessionHistoricalImportStagedItem(value);
          if (!staged) return { ok: false as const, category: 'record' as const };
          const createdWorkspaceMediaPaths: string[] = [];
          const persistedWorkspaceMediaPaths: string[] = [];
          let ownershipRecorded = false;
          const workingDirectory = request.plan === 'takeover'
            ? persistedTakeoverWorkingDirectory ?? null
            : staged.mediaWorkingDirectory ?? phaseSnapshot.linked.sessionPath;
          try {
            if (mode === 'validate') {
              return {
                ok: true as const,
                item: await validateExternalSessionHistoricalImportStagedItem({
                  staged,
                  linked: phaseSnapshot.linked,
                  credentials: phaseSnapshot.credentials,
                  cryptoContext: getPhaseCryptoContext(),
                  sessionId: request.sessionId,
                }),
              };
            }
            const item = await prepareExternalSessionHistoricalImportItem({
              item: staged.item,
              linked: phaseSnapshot.linked,
              credentials: phaseSnapshot.credentials,
              cryptoContext: getPhaseCryptoContext(),
              sessionId: request.sessionId,
              workingDirectory,
              sourceReadRoots: [],
              createdWorkspaceMediaPaths,
              persistedWorkspaceMediaPaths,
              // Cleanup custody is durably admitted from the staging manifest
              // before each destination write: the crash window between file
              // creation and the post-item recordCreatedWorkspaceMedia call
              // below can no longer orphan created workspace media. Intent
              // entries for candidates that were never created (dedupe or
              // failure) garbage-collect as a no-op; the later record call is
              // an idempotent dedupe for entries already admitted here.
              ...(workingDirectory
                ? {
                    recordIntendedWorkspaceMedia: async (media) => {
                      await staging.recordCreatedWorkspaceMedia({
                        operationId,
                        media: [media],
                      });
                    },
                  }
                : {}),
            });
            const ownedWorkspaceMedia = workingDirectory
              ? createdWorkspaceMediaPaths.map((candidateWorkspaceRelativePath) => ({
                workingDirectory,
                candidateWorkspaceRelativePath,
              }))
              : [];
            const workspaceMedia = workingDirectory
              ? [...new Set(persistedWorkspaceMediaPaths)].map(
                (candidateWorkspaceRelativePath) => ({
                  workingDirectory,
                  candidateWorkspaceRelativePath,
                }),
              )
              : [];
            if (ownedWorkspaceMedia.length > 0) {
              await staging.recordCreatedWorkspaceMedia({
                operationId,
                media: ownedWorkspaceMedia,
              });
              ownershipRecorded = true;
            }
            return {
              ok: true as const,
              item,
              ...(workspaceMedia.length > 0 ? { workspaceMedia } : {}),
              ...(workspaceMedia.length > 0
                ? {
                  cleanup: async () => {
                    const owned = await staging.readCreatedWorkspaceMediaForCleanup({
                      operationId,
                      media: workspaceMedia,
                    });
                    if (owned.length === 0) return;
                    const cleaned = await garbageCollectUncommittedSessionMedia({
                      workingDirectory: owned[0]!.workingDirectory,
                      candidateWorkspaceRelativePaths: owned.map(
                        (entry) => entry.candidateWorkspaceRelativePath,
                      ),
                      reason: 'interrupted_ingestion',
                    });
                    if (cleaned === null) {
                      throw new Error('historical_import_staged_media_cleanup_failed');
                    }
                    await staging.acknowledgeCreatedWorkspaceMediaCleanup({
                      operationId,
                      media: owned,
                    });
                  },
                }
                : {}),
            };
          } catch (error) {
            if (
              !ownershipRecorded
              && workingDirectory
              && createdWorkspaceMediaPaths.length > 0
            ) {
              const cleaned = await garbageCollectUncommittedSessionMedia({
                workingDirectory,
                candidateWorkspaceRelativePaths: createdWorkspaceMediaPaths,
                reason: 'interrupted_ingestion',
              });
              if (cleaned === null) {
                throw new Error('historical_import_staged_media_cleanup_failed');
              }
            }
            if (error instanceof ExternalSessionHistoricalImportRequiredItemError) {
              return { ok: false as const, category: error.category };
            }
            throw error;
          }
        },
      });
    },
    publishProgress: input.publishProgress ?? ((publishInput) =>
      publishExternalSessionOperationProgress({
        ...publishInput,
        activeServerDir: input.activeServerDir,
      })),
    convergeProgress: async (record, admission) => {
      const captured = admission ?? captureStarts.get(captureKey(record.request, input.accountScope));
      await convergeExternalSessionOperationProgressProjection(
        input.activeServerDir,
        record,
        {
          allowSettledTerminalPredecessorReplacement: true,
          ...(captured ? { credentials: captured.credentials } : {}),
          ...(captured?.accountScope ? { accountScope: captured.accountScope } : {}),
        },
      );
      const converged = await readExternalSessionOperationRecord(
        input.activeServerDir,
        record.operationId,
        captured?.accountScope,
      );
      if (!converged) {
        throw new Error(
          'external_session_operation_progress_convergence_record_missing',
        );
      }
      return converged;
    },
    validateProgressSelection: input.validateProgressSelection
      ?? (input.publishProgress
        ? async () => undefined
        : assertExternalSessionOperationProgressCanBeSelected),
    settlePriorTerminalProgressProjection: async (priorTerminalRecords, _incoming, admission) => {
      await settlePriorTerminalExternalSessionOperationProgressProjections(
        input.activeServerDir,
        priorTerminalRecords,
        {
          sessionAdmissionLockHeld: true,
          ...(admission ? { credentials: admission.credentials } : {}),
          ...(admission?.accountScope ? { accountScope: admission.accountScope } : {}),
          publish: async (publishInput) =>
            await publishExternalSessionOperationProgress({
              ...publishInput,
              sessionAdmissionLockHeld: true,
              ...(admission ? { credentials: admission.credentials } : {}),
              ...(admission?.accountScope ? { accountScope: admission.accountScope } : {}),
            }),
        },
      );
    },
    ...(input.preparePersistedTakeover
      ? { preparePersistedTakeover: input.preparePersistedTakeover }
      : {}),
    describeSource: async (request, admission) => {
      const { linked, firstPage, sourceIdentity: identity } = await captureSource(request, admission);
      const session = linked.rawSession as Readonly<Record<string, unknown>>;
      return {
        capturedSource: {
          sourceIdentity: identity,
          sourceGeneration: request.source.sourceGeneration,
          revision: revisionForTail(identity, firstPage.tailCursor),
          boundary: firstPage.tailCursor ?? 'empty',
        },
        linkedSessionRevision: Number.isSafeInteger(session.metadataVersion)
          ? Number(session.metadataVersion)
          : 0,
      };
    },
    releaseSourceCapture: (request, accountScope = input.accountScope) => {
      captureStarts.delete(captureKey(request, accountScope));
    },
    revalidateSource: async (request, capturedSource, sourceSnapshotEvidenceRef, accountScope) => {
      const current = await captureSource(request, undefined, accountScope);
      const identity = sourceIdentity(current.linked);
      if (
        identity !== capturedSource.sourceIdentity
        || capturedSource.sourceGeneration !== request.source.sourceGeneration
      ) {
        throw new ExternalSessionMaterializeSourceInterruptionError(
          'source_changed',
          'External session source identity changed before explicit continuation.',
        );
      }
      const { resolved } = current;
      if (!resolved.providerOps.pageTranscript || !resolved.providerOps.readAfterTranscript) {
        throw new ExternalSessionMaterializeSourceInterruptionError(
          'source_unavailable',
          'External session transcript source cannot be revalidated before continuation.',
        );
      }

      if (sourceSnapshotEvidenceRef.startsWith('empty:')) {
        const currentPage = await readTranscriptPage(() => resolved.providerOps.pageTranscript!({
          source: current.linked.source,
          remoteSessionId: current.linked.remoteSessionId,
          direction: 'older',
          maxBytes: CAPTURE_MAX_BYTES,
          maxItems: 1,
        }));
        if (currentPage.truncated) {
          throw new ExternalSessionMaterializeSourceInterruptionError(
            'source_changed',
            'External session transcript continuity cannot be verified before continuation.',
          );
        }
        return;
      }

      let readAfter: ExternalSessionTranscriptReadAfter;
      try {
        readAfter = await resolved.providerOps.readAfterTranscript({
          source: current.linked.source,
          remoteSessionId: current.linked.remoteSessionId,
          cursor: sourceSnapshotEvidenceRef,
          maxBytes: CAPTURE_MAX_BYTES,
          maxItems: 1,
        });
      } catch {
        throw new ExternalSessionMaterializeSourceInterruptionError(
          'source_unavailable',
          'External session transcript source could not be revalidated before continuation.',
        );
      }
      requireContinuousReadAfter(readAfter, sourceSnapshotEvidenceRef);
    },
    readNewestFirstPages: async function* (
      request,
      persistedTakeoverWorkingDirectory,
      accountScope,
    ) {
      const key = captureKey(request, accountScope ?? input.accountScope);
      const capture = captureStarts.get(key);
      if (!capture) throw new Error('external_session_capture_boundary_unavailable');
      const { linked, resolved, sourceReadRoots } = capture;
      const workingDirectory = resolveHistoricalImportWorkingDirectory({
        request,
        linked,
        persistedTakeoverWorkingDirectory,
      });
      if (!resolved.providerOps.pageTranscript || !resolved.providerOps.readAfterTranscript) {
        throw new Error('external_session_transcript_capture_unavailable');
      }
      let cursor: string | undefined;
      const seenCursors = new Set<string>();
      let page = capture.firstPage;
      let pageIndex = 0;
      for (; pageIndex < MAX_CAPTURE_PAGES; pageIndex += 1) {
        const stillCurrent = preservesCapturedTranscriptTail(page, capture.capturedTailCursor, pageIndex);
        const prepared = await stageRequiredHistoricalItems({
          transcriptItems: page.items,
          workingDirectory,
          sourceReadRoots,
          sourceGeneration: request.source.sourceGeneration,
          sourcePageIndex: pageIndex,
        });
        yield {
          groupId: groupId(pageIndex, cursor),
          items: prepared.items,
          requiredItemFailures: mergeRequiredItemFailures(
            requiredItemFailuresFromTranscriptDiagnostics({
              diagnostics: page.diagnostics?.filter((diagnostic) => diagnostic.severity === 'required') ?? [],
              sourceGeneration: request.source.sourceGeneration,
              sourcePageIndex: pageIndex,
            }),
            prepared.requiredItemFailures,
          ),
          sourceRead: {
            availability: 'reachable' as const,
            sourceIdentity: capture.sourceIdentity,
            sourceGeneration: request.source.sourceGeneration,
            revision: revisionForTail(capture.sourceIdentity, capture.capturedTailCursor),
            relationshipToCapture: stillCurrent ? 'same' as const : 'rewritten' as const,
            eof: false,
          },
        };
        if (!stillCurrent) return;
        if (!page.hasMore) break;
        if (!page.nextCursor || seenCursors.has(page.nextCursor)) {
          throw new Error('external_session_transcript_cursor_cycle');
        }
        seenCursors.add(page.nextCursor);
        cursor = page.nextCursor;
        page = await readTranscriptPage(() => resolved.providerOps.pageTranscript!({
          source: linked.source,
          remoteSessionId: linked.remoteSessionId,
          direction: 'older',
          cursor,
          maxBytes: CAPTURE_MAX_BYTES,
          maxItems: CAPTURE_MAX_ITEMS,
        }));
      }
      if (pageIndex >= MAX_CAPTURE_PAGES) {
        throw new Error('external_session_transcript_page_limit');
      }

      let catchUpCursor = capture.capturedTailCursor;
      let catchUpIndex = 0;
      if (catchUpCursor !== null) {
        for (; catchUpIndex < MAX_CAPTURE_PAGES; catchUpIndex += 1) {
          const readAfterCursor: string = catchUpCursor;
          let readAfter: ExternalSessionTranscriptReadAfter;
          try {
            readAfter = await resolved.providerOps.readAfterTranscript!({
              source: linked.source,
              remoteSessionId: linked.remoteSessionId,
              cursor: readAfterCursor,
              maxBytes: CAPTURE_MAX_BYTES,
              maxItems: CAPTURE_MAX_ITEMS,
            });
          } catch {
            throw new ExternalSessionMaterializeSourceInterruptionError(
              'source_unavailable',
              'External session transcript source could not be read during catch-up.',
            );
          }
          const appended = requireContinuousReadAfter(readAfter, readAfterCursor);
          const nextCursor: string | null = appended.nextCursor;
          const diagnosticFailures = requiredItemFailuresFromTranscriptDiagnostics({
            diagnostics: appended.diagnostics,
            sourceGeneration: request.source.sourceGeneration,
            sourcePageIndex: pageIndex + catchUpIndex + 1,
          });
          if (nextCursor === readAfterCursor && diagnosticFailures.total === 0) {
            if (appended.items.length === 0) break;
            throw new Error('external_session_transcript_catch_up_cursor_stalled');
          }
          if (appended.items.length === 0 && diagnosticFailures.total === 0) {
            catchUpCursor = nextCursor;
            continue;
          }
          const prepared = await stageRequiredHistoricalItems({
            transcriptItems: appended.items,
            workingDirectory,
            sourceReadRoots,
            sourceGeneration: request.source.sourceGeneration,
            sourcePageIndex: pageIndex + catchUpIndex + 1,
          });
          yield {
            groupId: `historical-catch-up:${catchUpIndex}:${createHash('sha256')
              .update(readAfterCursor, 'utf8')
              .digest('hex')
              .slice(0, 16)}`,
            replayOrder: -1 - catchUpIndex,
            items: prepared.items,
            requiredItemFailures: mergeRequiredItemFailures(
              diagnosticFailures,
              prepared.requiredItemFailures,
            ),
            sourceRead: {
              availability: 'reachable' as const,
              sourceIdentity: capture.sourceIdentity,
              sourceGeneration: request.source.sourceGeneration,
              revision: revisionForTail(capture.sourceIdentity, nextCursor),
              relationshipToCapture: 'appended' as const,
              eof: false,
            },
          };
          if (nextCursor === readAfterCursor) break;
          catchUpCursor = nextCursor;
        }
        if (catchUpIndex >= MAX_CAPTURE_PAGES) {
          throw new Error('external_session_transcript_catch_up_limit');
        }
      }

      const finalPage = await readTranscriptPage(() => resolved.providerOps.pageTranscript!({
        source: linked.source,
        remoteSessionId: linked.remoteSessionId,
        direction: 'older',
        maxBytes: CAPTURE_MAX_BYTES,
        maxItems: 1,
      }));
      const finalTail = finalPage.tailCursor;
      const finalMatches = finalTail === catchUpCursor;
      yield {
        groupId: `historical-final-validation:${catchUpIndex}`,
        replayOrder: -1 - catchUpIndex,
        items: [],
        sourceRead: {
          availability: 'reachable' as const,
          sourceIdentity: capture.sourceIdentity,
          sourceGeneration: request.source.sourceGeneration,
          revision: revisionForTail(capture.sourceIdentity, finalTail),
          relationshipToCapture: finalMatches
            ? finalTail === capture.capturedTailCursor ? 'same' as const : 'appended' as const
            : 'rewritten' as const,
          eof: finalMatches,
        },
      };
    },
    readFinalCatchUpPages: async function* (
      request,
      sourceSnapshotEvidenceRef,
      persistedTakeoverWorkingDirectory,
      accountScope,
    ) {
      const current = await captureSource(request, undefined, accountScope);
      const workingDirectory = resolveHistoricalImportWorkingDirectory({
        request,
        linked: current.linked,
        persistedTakeoverWorkingDirectory,
      });
      const identity = sourceIdentity(current.linked);
      const { resolved, sourceReadRoots } = current;
      if (!resolved.providerOps.pageTranscript || !resolved.providerOps.readAfterTranscript) {
        throw new ExternalSessionMaterializeSourceInterruptionError(
          'source_unavailable',
          'External session transcript source cannot be revalidated before finalization.',
        );
      }

      if (sourceSnapshotEvidenceRef.startsWith('empty:')) {
        let cursor: string | undefined;
        let page = await readTranscriptPage(() => resolved.providerOps.pageTranscript!({
          source: current.linked.source,
          remoteSessionId: current.linked.remoteSessionId,
          direction: 'older',
          maxBytes: CAPTURE_MAX_BYTES,
          maxItems: CAPTURE_MAX_ITEMS,
        }));
        const finalTail = page.tailCursor;
        if (finalTail === null && !hasRequiredTranscriptDiagnostics(page)) return;
        const seenCursors = new Set<string>();
        for (let pageIndex = 0; pageIndex < MAX_CAPTURE_PAGES; pageIndex += 1) {
          if (!preservesCapturedTranscriptTail(page, finalTail, pageIndex)) {
            throw new ExternalSessionMaterializeSourceInterruptionError(
              'source_changed',
              'External session source changed during final catch-up.',
            );
          }
          const prepared = await stageRequiredHistoricalItems({
            transcriptItems: page.items,
            workingDirectory,
            sourceReadRoots,
            sourceGeneration: request.source.sourceGeneration,
            sourcePageIndex: pageIndex,
          });
          // The source walks newest-to-oldest here. Reserve an order below the
          // acknowledged empty capture, with later (older) pages ordered first,
          // so the staging owner can stream each page immediately and replay
          // the extension chronologically without a whole-corpus reversal.
          yield {
            groupId: `final-empty-catch-up:${pageIndex}:${createHash('sha256')
              .update(cursor ?? 'initial', 'utf8')
              .digest('hex')
              .slice(0, 16)}`,
            replayOrder: -MAX_CAPTURE_PAGES + pageIndex,
            items: prepared.items,
            requiredItemFailures: mergeRequiredItemFailures(
              requiredItemFailuresFromTranscriptDiagnostics({
                diagnostics: page.diagnostics?.filter((diagnostic) => diagnostic.severity === 'required') ?? [],
                sourceGeneration: request.source.sourceGeneration,
                sourcePageIndex: pageIndex,
              }),
              prepared.requiredItemFailures,
            ),
            sourceRead: {
              availability: 'reachable',
              sourceIdentity: identity,
              sourceGeneration: request.source.sourceGeneration,
              revision: revisionForTail(identity, finalTail),
              relationshipToCapture: 'appended',
              eof: false,
            },
          };
          if (!page.hasMore) break;
          if (!page.nextCursor || seenCursors.has(page.nextCursor)) {
            throw new ExternalSessionMaterializeSourceInterruptionError(
              'source_changed',
              'External session final catch-up cursor became invalid.',
            );
          }
          seenCursors.add(page.nextCursor);
          cursor = page.nextCursor;
          page = await readTranscriptPage(() => resolved.providerOps.pageTranscript!({
            source: current.linked.source,
            remoteSessionId: current.linked.remoteSessionId,
            direction: 'older',
            cursor,
            maxBytes: CAPTURE_MAX_BYTES,
            maxItems: CAPTURE_MAX_ITEMS,
          }));
          if (pageIndex === MAX_CAPTURE_PAGES - 1) {
            throw new ExternalSessionMaterializeSourceInterruptionError(
              'source_unavailable',
              'External session final catch-up exceeded its bounded page limit.',
            );
          }
        }
        // A diagnostic-only page establishes the refusal but has no valid
        // cursor to use for a success witness.
        if (finalTail === null) return;
        const finalPage = await readTranscriptPage(() => resolved.providerOps.pageTranscript!({
          source: current.linked.source,
          remoteSessionId: current.linked.remoteSessionId,
          direction: 'older',
          maxBytes: CAPTURE_MAX_BYTES,
          maxItems: 1,
        }));
        if (
          finalPage.tailCursor !== finalTail
          || finalPage.truncated
        ) {
          throw new ExternalSessionMaterializeSourceInterruptionError(
            'source_changed',
            'External session source changed during final catch-up validation.',
          );
        }
        yield {
          groupId: `final-empty-validation:${createHash('sha256')
            .update(finalTail, 'utf8')
            .digest('hex')
            .slice(0, 16)}`,
          items: [],
          sourceRead: {
            availability: 'reachable',
            sourceIdentity: identity,
            sourceGeneration: request.source.sourceGeneration,
            revision: revisionForTail(identity, finalTail),
            relationshipToCapture: 'appended',
            eof: true,
          },
        };
        return;
      }

      let cursor = sourceSnapshotEvidenceRef;
      let appendedPageCount = 0;
      for (; appendedPageCount < MAX_CAPTURE_PAGES; appendedPageCount += 1) {
        let readAfter: ExternalSessionTranscriptReadAfter;
        try {
          readAfter = await resolved.providerOps.readAfterTranscript({
            source: current.linked.source,
            remoteSessionId: current.linked.remoteSessionId,
            cursor,
            maxBytes: CAPTURE_MAX_BYTES,
            maxItems: CAPTURE_MAX_ITEMS,
          });
        } catch {
          throw new ExternalSessionMaterializeSourceInterruptionError(
            'source_unavailable',
            'External session transcript source could not be read during final catch-up.',
          );
        }
        const appended = requireContinuousReadAfter(readAfter, cursor);
        const nextCursor = appended.nextCursor;
        const diagnosticFailures = requiredItemFailuresFromTranscriptDiagnostics({
          diagnostics: appended.diagnostics,
          sourceGeneration: request.source.sourceGeneration,
          sourcePageIndex: appendedPageCount,
        });
        if (nextCursor === cursor && diagnosticFailures.total === 0) {
          if (appended.items.length === 0) break;
          throw new ExternalSessionMaterializeSourceInterruptionError(
            'source_changed',
            'External session final catch-up cursor did not advance.',
          );
        }
        if (appended.items.length === 0 && diagnosticFailures.total === 0) {
          cursor = nextCursor;
          continue;
        }
        const prepared = await stageRequiredHistoricalItems({
          transcriptItems: appended.items,
          workingDirectory,
          sourceReadRoots,
          sourceGeneration: request.source.sourceGeneration,
          sourcePageIndex: appendedPageCount,
        });
        yield {
          groupId: `final-catch-up:${createHash('sha256')
            .update(cursor, 'utf8')
            .digest('hex')
            .slice(0, 16)}`,
          items: prepared.items,
          requiredItemFailures: mergeRequiredItemFailures(
            diagnosticFailures,
            prepared.requiredItemFailures,
          ),
          sourceRead: {
            availability: 'reachable',
            sourceIdentity: identity,
            sourceGeneration: request.source.sourceGeneration,
            revision: revisionForTail(identity, nextCursor),
            relationshipToCapture: 'appended',
            eof: false,
          },
        };
        if (nextCursor === cursor) return;
        cursor = nextCursor;
      }
      if (appendedPageCount >= MAX_CAPTURE_PAGES) {
        throw new ExternalSessionMaterializeSourceInterruptionError(
          'source_unavailable',
          'External session final catch-up exceeded its bounded page limit.',
        );
      }
      const finalCurrent = current;
      const finalResolved = resolved;
      // Cursors are opaque. A catch-up cursor and a page tail at the same position can be
      // different strings (a source may carry resume state in one), so only then does the
      // source itself decide whether the catch-up cursor is still at its end.
      const finalPage = await readTranscriptPage(() => finalResolved.providerOps.pageTranscript!({
        source: finalCurrent.linked.source,
        remoteSessionId: finalCurrent.linked.remoteSessionId,
        direction: 'older',
        maxBytes: CAPTURE_MAX_BYTES,
        maxItems: 1,
      }));
      let requiredDiagnostics = finalPage.diagnostics?.filter((diagnostic) => diagnostic.severity === 'required') ?? [];
      if (requiredDiagnostics.length === 0) {
        let alreadyCurrent = !finalPage.truncated && finalPage.tailCursor === cursor;
        if (!finalPage.truncated && !alreadyCurrent) {
          let continuity: ExternalSessionTranscriptReadAfter;
          try {
            continuity = await finalResolved.providerOps.readAfterTranscript!({
              source: finalCurrent.linked.source,
              remoteSessionId: finalCurrent.linked.remoteSessionId,
              cursor,
              maxBytes: CAPTURE_MAX_BYTES,
              maxItems: 1,
            });
          } catch {
            throw new ExternalSessionMaterializeSourceInterruptionError(
              'source_unavailable',
              'External session transcript source could not be read before finalization.',
            );
          }
          alreadyCurrent = continuity.outcome === 'already_current';
          requireContinuousReadAfter(continuity, cursor);
          if (continuity.outcome === 'read_failed' || continuity.outcome === 'advanced') {
            requiredDiagnostics = continuity.diagnostics?.filter((diagnostic) => diagnostic.severity === 'required') ?? [];
          }
        }
        if (!alreadyCurrent && requiredDiagnostics.length === 0) {
          throw new ExternalSessionMaterializeSourceInterruptionError(
            'source_changed',
            'External session source was rewritten before finalization.',
          );
        }
      }
      if (appendedPageCount === 0 && requiredDiagnostics.length === 0) return;
      yield {
        groupId: `final-catch-up-validation:${createHash('sha256')
          .update(cursor, 'utf8')
          .digest('hex')
          .slice(0, 16)}`,
        items: [],
        ...(requiredDiagnostics.length ? {
          requiredItemFailures: requiredItemFailuresFromTranscriptDiagnostics({
            diagnostics: requiredDiagnostics,
            sourceGeneration: request.source.sourceGeneration,
            sourcePageIndex: appendedPageCount,
          }),
        } : {}),
        sourceRead: {
          availability: 'reachable',
          sourceIdentity: identity,
          sourceGeneration: request.source.sourceGeneration,
          revision: revisionForTail(identity, cursor),
          relationshipToCapture: 'appended',
          eof: requiredDiagnostics.length === 0,
        },
      };
    },
    sendHistoricalCommand: input.sendHistoricalCommand,
  });
}
