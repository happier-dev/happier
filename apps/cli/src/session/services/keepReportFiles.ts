import { randomUUID } from 'node:crypto';
import type { WorkerDeliverableReferenceV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import type { ArtifactReturnedV1, ArtifactReturnPublicationV1 } from '@happier-dev/protocol/artifacts/artifactReturnedV1';
import { readActionFailureEnvelope } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { readUnexpectedActionErrorDiagnosticV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { logger } from '@/ui/logger';

const readErrorCode = (error: unknown): string | undefined => {
  const code = error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
  return typeof code === 'string' && code ? code : undefined;
};

type WorkspaceFile = Extract<WorkerDeliverableReferenceV1, { kind: 'workspace_file' }>;

/**
 * Keeps the files a report lists, before the host commits that report, so they open after the worker,
 * its folder and its computer are gone. A file that can't be kept stays in the report with the owner's code.
 * A report without files costs nothing here.
 */
export async function keepReportFiles<Report extends Readonly<{ deliverables?: readonly WorkerDeliverableReferenceV1[] }>>(params: Readonly<{
  report: Report;
  /** The identity the report is committed with. Without one, the returned id has to be used for the commit. */
  eventId?: string;
  by: ArtifactReturnedV1['by'];
  forSessionId?: string | null;
  projectKey?: string | null;
  signal?: AbortSignal;
  /** `artifact.publish_from_file` of the host that commits the report, in the requester's own context. */
  publish: (file: Readonly<{ path: string; title?: string }>, returnPublication: ArtifactReturnPublicationV1) => Promise<unknown>;
}>): Promise<Readonly<{ report: Report; eventId?: string }>> {
  const { report } = params;
  if (!report.deliverables?.some(item => item.kind === 'workspace_file')) return { report, eventId: params.eventId };
  const eventId = params.eventId ?? randomUUID();
  const returnPublication: ArtifactReturnPublicationV1 = {
    returned: { v: 1, at: Date.now(), by: params.by, ...(params.forSessionId ? { forSessionId: params.forSessionId } : {}) },
    eventId, ...(params.projectKey ? { projectKey: params.projectKey } : {}),
  };
  const keep = async (item: WorkspaceFile): Promise<WorkerDeliverableReferenceV1> => {
    const { notKept: _earlier, ...file } = item;
    let kept: unknown;
    try {
      kept = await params.publish({ path: file.path, ...(file.title ? { title: file.title } : {}) }, returnPublication);
    } catch (error) {
      // Cancelling ends the whole return. Any other failure belongs to this file alone.
      params.signal?.throwIfAborted();
      const failure = readActionFailureEnvelope(error);
      const errorCode = readErrorCode(error);
      if (!failure && !errorCode) logger.warnLocalFile('[KeepReportFiles] Unexpected failure', readUnexpectedActionErrorDiagnosticV1(error));
      kept = failure ?? { ok: false, errorCode: errorCode ?? 'artifact_action_failed' };
    }
    const failure = readActionFailureEnvelope(kept);
    if (failure) return { ...file, notKept: { code: failure.errorCode } };
    const { artifactId, revision, mime } = kept as Readonly<{ artifactId: string; revision: Readonly<{ bodyVersion: number }>; mime?: string }>;
    return { kind: 'artifact', artifactId, bodyVersion: revision.bodyVersion, ...(file.title ? { title: file.title } : {}),
      ...(mime ? { mime } : {}), sourcePath: file.path };
  };
  const deliverables = await Promise.all(report.deliverables.map(item => item.kind === 'workspace_file' ? keep(item) : item));
  return { report: { ...report, deliverables }, eventId };
}
