import { logger } from '@/ui/logger';
import { composeWorkflowRunWorkerUpdateV1 } from '@happier-dev/protocol/workflows/composeWorkflowRunWorkerUpdateV1';
import { workflowOriginReportLocalId } from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import { buildAcpAgentMessageEnvelope } from '@/api/session/acpMessageEnvelope';
import type { WorkflowAcceptedSnapshotV1 } from '@happier-dev/protocol/workflows/workflowDefinitionV1';
import { projectWorkflowOriginAttribution } from '@/agent/runtime/session/contextOnly/workflowOriginInput';
import { resolveSessionTransportContextFromMaterial, sealSessionMessageContent } from '@/session/transport/encryption/sessionEncryptionContext';
import { readKeptScopedSession } from '../sessionRegistry';
import { openKeptScopedSession } from '../spawn/resolveRestrictedDaemonSessionAttach';
import type { readScopedSessionHomeAuthority } from '../spawn/scopedSessionHomeCalls';

type Composition = Parameters<typeof composeWorkflowRunWorkerUpdateV1>[0];

export async function sealScopedWorkflowOriginReport(input: Readonly<{
  home: Parameters<typeof readScopedSessionHomeAuthority>[0] & { installationId: string };
  accountId: string;
  accepted: WorkflowAcceptedSnapshotV1;
  run: Composition['run'];
  revision: number;
  finalResult?: Composition['finalResult'];
  signal?: AbortSignal;
}>) {
  const { accepted, run, finalResult, signal } = input;
  try {
    const sessionId = accepted.origin?.originSessionId;
    if (!sessionId) return undefined;
    const kept = await readKeptScopedSession(sessionId);
    const origin = kept?.scopedSessionRequester.attribution;
    if (!kept || origin?.accountId !== input.accountId || origin.machineId !== accepted.machineId
      || origin.installationId !== input.home.installationId) return undefined;
    const composition = { run, finalResult };
    const update = composeWorkflowRunWorkerUpdateV1(composition);
    if (update?.workerKind !== 'workflow_run') return undefined;
    const promptUpdate = finalResult?.report ? composeWorkflowRunWorkerUpdateV1({ ...composition, forAgent: true }) : undefined;
    const scope = await openKeptScopedSession(kept, input.home, signal);
    const opened = scope?.opened;
    if (!opened || opened.material.mode !== 'e2ee') return undefined;
    try {
      if (opened.rawSession.currentStorageState !== 'hosted') return undefined;
      const crypto = resolveSessionTransportContextFromMaterial(opened);
      if (!crypto.ok || crypto.mode !== 'e2ee') return undefined;
      try {
        const envelope = sealSessionMessageContent({ ...crypto, payload: buildAcpAgentMessageEnvelope({
          provider: 'happier',
          body: { type: 'event', id: workflowOriginReportLocalId(run.id, input.revision), data: { type: 'worker-update', update } },
          meta: { scopedWorkflowOriginReport: {
            ...projectWorkflowOriginAttribution(accepted), update, ...(promptUpdate ? { promptUpdate } : {}),
            revision: input.revision, attentionRequired: false, wake: true,
          } },
        }) });
        return envelope.t === 'encrypted' ? envelope : undefined;
      } finally {
        crypto.ctx.encryptionKey.fill(0);
      }
    } finally {
      opened.material.dataEncryptionKey.fill(0);
    }
  } catch {
    signal?.throwIfAborted();
    logger.warnLocalFile('[WORKFLOW] Scoped terminal report unavailable', { runId: run.id });
    return undefined;
  }
}
