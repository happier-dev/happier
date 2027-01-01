import { randomUUID } from 'node:crypto';
import { raceWithAbort } from '@happier-dev/cli-common/plugins/http';
import { isVersionedArtifact, type VersionedWorkerArtifactV1, type SessionUpdatePostOutputV1, type WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { ArtifactReturnedV1, ArtifactReturnPublicationV1, ReturnedCheckV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { configuration } from '@/configuration';
import { logger } from '@/ui/logger';

const readErrorCode = (error: unknown): string | undefined => {
  const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
  return typeof code === 'string' && code ? code : undefined;
};

export { isVersionedArtifact };

const checked = ({ checks }: Pick<VersionedWorkerArtifactV1, 'checks'>) => checks?.length ? { checks } : {};

type WorkspaceFile = Extract<WorkerDeliverableReferenceV1, { kind: 'workspace_file' }>;
type FileNotKept = NonNullable<SessionUpdatePostOutputV1['filesNotKept']>[number];
/** `unconfirmed`: Stop ended the wait after the file was sent, so its Home may have kept it. */
type KeptReference = Readonly<{
  reference: WorkerDeliverableReferenceV1;
  failure?: FileNotKept;
  unconfirmed?: true;
  reportArtifact?: VersionedWorkerArtifactV1;
}>;

export function reportHasFilesToKeep(
  deliverables: readonly WorkerDeliverableReferenceV1[] | undefined,
): deliverables is readonly WorkerDeliverableReferenceV1[] {
  return deliverables?.some(item => item.kind === 'workspace_file' || isVersionedArtifact(item)) ?? false;
}

/**
 * Keeps the files a report lists, before the host commits that report, so they open after the worker,
 * its folder and its computer are gone. A file that can't be kept stays in the report with the owner's code.
 * It also records the edition named by an existing Artifact reference.
 */
export async function keepReportFiles<Report extends Readonly<{ deliverables?: readonly WorkerDeliverableReferenceV1[] }>>(params: Readonly<{
  report: Report;
  /** The identity the report is committed with. Without one, the returned id has to be used for the commit. */
  eventId?: string;
  by: ArtifactReturnedV1['by'];
  forSessionId?: string | null;
  projectKey?: string | null;
  signal?: AbortSignal;
  /** Ends publication while allowing the host to commit the completed report. */
  publicationSignal?: AbortSignal;
  /** `artifact.publish_from_file` of the host that commits the report, in the requester's own context. */
  publish: (file: Readonly<{ path: string; title?: string; checks?: ReturnedCheckV1[] }>, returnPublication: ArtifactReturnPublicationV1,
    signal?: AbortSignal) => Promise<unknown>;
  recordReturn: (input: Readonly<{ artifactId: string; bodyVersion: number; returned: ArtifactReturnedV1; checks?: readonly ReturnedCheckV1[]; signal: AbortSignal }>) => Promise<unknown>;
}>): Promise<Readonly<{
  report: Report;
  eventId?: string;
  filesNotKept?: FileNotKept[];
  unconfirmedFiles?: ReadonlySet<number>;
  reportArtifacts?: VersionedWorkerArtifactV1[];
}>> {
  const { report } = params;
  const { deliverables } = report;
  if (!reportHasFilesToKeep(deliverables)) return { report, eventId: params.eventId };
  const returned: ArtifactReturnedV1 = { v: 1, at: Date.now(), by: params.by,
    ...(params.forSessionId ? { forSessionId: params.forSessionId } : {}) };
  const hasFiles = deliverables.some(item => item.kind === 'workspace_file');
  const eventId = hasFiles ? params.eventId ?? randomUUID() : params.eventId;
  const { signal, publicationSignal } = params;
  const publication = signal && publicationSignal ? AbortSignal.any([signal, publicationSignal]) : publicationSignal ?? signal;
  const keep = async (item: WorkspaceFile, returnPublication: ArtifactReturnPublicationV1): Promise<KeptReference> => {
    const { notKept: _earlier, ...file } = item;
    let kept: unknown;
    let sent = false;
    let unconfirmed: true | undefined;
    try {
      publication?.throwIfAborted();
      sent = true;
      kept = await raceWithAbort(params.publish({ path: file.path, ...(file.title ? { title: file.title } : {}), ...checked(file) },
        returnPublication, publication), publication);
    } catch (error) {
      signal?.throwIfAborted();
      const cause = publication?.aborted ? publication.reason : error;
      const failure = readActionFailureEnvelope(cause);
      const errorCode = readErrorCode(cause);
      if (!failure && !errorCode) logger.warnLocalFile('[KeepReportFiles] Unexpected failure', readUnexpectedActionErrorDiagnosticV1(error));
      kept = failure ?? { ok: false, errorCode: errorCode ?? 'artifact_action_failed' };
      unconfirmed = sent && publication?.aborted ? true : undefined;
    }
    const failure = readActionFailureEnvelope(kept);
    if (failure) {
      const code = failure.errorCode;
      return {
        reference: { ...file, notKept: { code } },
        ...(unconfirmed ? { unconfirmed } : {}),
        failure: { path: file.path, code,
          ...(code === 'download_too_large' && failure.error !== code ? { message: failure.error } : {}) },
      };
    }
    const { artifactId, revision, mime } = kept as Readonly<{ artifactId: string; revision: Readonly<{ bodyVersion: number }>; mime?: string }>;
    return { reference: { kind: 'artifact', artifactId, bodyVersion: revision.bodyVersion,
      ...(file.title ? { title: file.title } : {}), ...checked(file), ...(mime ? { mime } : {}), sourcePath: file.path } };
  };
  const project = params.projectKey ? { projectKey: params.projectKey } : {};
  const record = async ({ artifactId, bodyVersion, ...item }: VersionedWorkerArtifactV1) => {
    let code: string | undefined;
    let recorded = false;
    const timeout = AbortSignal.timeout(configuration.sessionControlHttpTimeoutMs);
    const recordSignal = publication ? AbortSignal.any([publication, timeout]) : timeout;
    try {
      recordSignal.throwIfAborted();
      const result = await raceWithAbort(params.recordReturn({ artifactId, bodyVersion, returned, ...checked(item), signal: recordSignal }), recordSignal);
      signal?.throwIfAborted();
      code = readActionFailureEnvelope(result)?.errorCode;
      recorded = !code && !!result && typeof result === 'object' && 'recorded' in result && result.recorded === true;
    } catch (error) {
      signal?.throwIfAborted();
      const cause = publication?.aborted ? publication.reason : error;
      code = (timeout.aborted && !publication?.aborted ? 'transport_timeout' : undefined)
        ?? readActionFailureEnvelope(cause)?.errorCode ?? readErrorCode(cause) ?? 'artifact_action_failed';
    }
    if (code) logger.infoFile('[Artifacts] Could not record return', { code });
    return { code, recorded };
  };
  const kept = await Promise.all(deliverables.map(async (item, outputIndex): Promise<KeptReference> => {
    if (item.kind === 'workspace_file' && eventId !== undefined) return keep(item, { returned, eventId, outputIndex, ...project });
    if (isVersionedArtifact(item)) {
      const { notKept: _earlier, ...candidate } = item;
      const { code, recorded } = await record(candidate);
      const reference = code ? { ...candidate, notKept: { code } } : candidate;
      return { reference, ...(code || recorded ? { reportArtifact: reference } : {}) };
    }
    return { reference: item };
  }));
  const unconfirmedFiles = new Set(kept.flatMap((item, index) => item.unconfirmed ? [index] : []));
  const filesNotKept = kept.flatMap(item => item.failure ? [item.failure] : []);
  const reportArtifacts = kept.flatMap(item => item.reportArtifact ? [item.reportArtifact] : []);
  return {
    report: { ...report, deliverables: kept.map(item => item.reference) },
    eventId,
    ...(filesNotKept.length > 0 ? { filesNotKept } : {}),
    ...(unconfirmedFiles.size ? { unconfirmedFiles } : {}),
    ...(reportArtifacts.length ? { reportArtifacts } : {}),
  };
}
