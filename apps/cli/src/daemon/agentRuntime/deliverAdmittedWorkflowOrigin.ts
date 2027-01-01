import { bindScopedWorkflowOriginReportPath, ScopedWorkflowOriginReportResponseSchema, workflowOriginReportLocalId, type ScopedWorkflowOriginReportRequest } from '@happier-dev/protocol/workflows/workflowOriginReportV1';
import { z } from 'zod/mini';
import axios from '@/api/client/credentialAxios';
import { openSessionMessageContent, resolveSessionTransportContextFromMaterial } from '@/session/transport/encryption/sessionEncryptionContext';
import { WorkflowOriginDaemonWorkerOfferSchema } from '@/agent/runtime/session/process/workflowOriginDaemonProtocol';
import { readKeptScopedSession } from '../sessionRegistry';
import { authorizeScopedSessionRuntimeCall, readScopedSessionHomeAuthority } from '../spawn/scopedSessionHomeCalls';
import { openKeptScopedSession } from '../spawn/resolveRestrictedDaemonSessionAttach';
import { createWorkflowOriginDeliveryReader } from '@/agent/runtime/session/contextOnly/workflowOriginInput';
import type { WorkflowOriginDaemonDemand, WorkflowOriginDaemonResult } from '@/agent/runtime/session/process/workflowOriginDaemonProtocol';
import type { AgentRuntimeDaemonServiceResponseV1 } from '@/agent/runtime/session/process/agentRuntimeDaemonServiceProtocol';
import { resolveAutomationWorkerAccountEncryption } from '@/plugins/runtime/automations/automationAccountCurrentness';
import { logger } from '@/ui/logger';
import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';
import { createWorkflowRunStorageClient } from '../workflows/workflowRunStorageClient';

export async function deliverAdmittedWorkflowOrigin(params: Readonly<{
  sessionId: string;
  machineId: string;
  serverHttpBaseUrl: string;
  demand: WorkflowOriginDaemonDemand;
  signal: AbortSignal;
  isCurrent: () => Promise<boolean>;
}> & ({ bootstrap: AdmittedRequesterSessionBootstrap }
  | { scopedHome: Parameters<typeof readScopedSessionHomeAuthority>[0] })): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const { demand, sessionId, machineId, serverHttpBaseUrl, signal } = params;
  const bootstrap = 'bootstrap' in params ? params.bootstrap : undefined;
  const isCurrent = async () => (!bootstrap || await bootstrap.isCurrent(signal)) && await params.isCurrent();
  const unavailable = { ok: false as const, error: {
    code: 'workflow_origin_delivery_unavailable', message: 'Workflow origin delivery is unavailable',
  } };
  if (!await isCurrent()) return unavailable;
  const reader = createWorkflowOriginDeliveryReader('scopedHome' in params ? {
    scopedReport: createScopedReportSource(params.scopedHome, sessionId),
  } : {
    accountId: params.bootstrap.attribution.accountId, originSessionId: sessionId, machineId,
    ...(demand.kind === 'page' ? { sessionEncryptionMode: demand.sessionEncryptionMode } : {}),
    storage: createWorkflowRunStorageClient({ token: params.bootstrap.credentials.token, machineId }),
    resolveEncryption: async signal => await resolveAutomationWorkerAccountEncryption({
      token: params.bootstrap.credentials.token, credentials: params.bootstrap.credentials, serverBaseUrl: serverHttpBaseUrl, signal,
    }),
    isCurrent,
    onError: () => logger.warnLocalFile('[DAEMON RUN] Workflow origin content unavailable', { sessionId }),
  });
  const result = await (async (): Promise<WorkflowOriginDaemonResult> => {
    switch (demand.kind) {
      case 'page': {
        const { steps, workers, ...page } = await reader.readPage(demand.cursor, signal);
        return { kind: demand.kind, ...page, steps: [...steps], workers: [...workers] };
      }
      case 'step_current':
        return { kind: demand.kind, current: await reader.isStepDeliverable(demand.localInputId, demand.offer, signal) };
      case 'step_withdrawn':
        await reader.reportStepWithdrawn(demand.localInputId, demand.offer, signal);
        return { kind: demand.kind };
      case 'worker_current':
        return { kind: demand.kind, current: await reader.isWorkerCurrent(demand.worker, signal) };
      case 'worker_acknowledged':
        await reader.acknowledgeWorker(demand.runId, demand.revision, signal);
        return { kind: demand.kind };
    }
  })();
  if (!await isCurrent()) return unavailable;
  return { ok: true, result: { kind: 'workflow_origin.delivery', delivery: result } };
}

const storedReportSchema = z.object({
  role: z.literal('agent'),
  content: z.object({
    type: z.literal('acp'),
    data: z.object({ type: z.literal('event'), id: z.string(), data: z.object({ type: z.literal('worker-update') }) }),
  }),
  meta: z.object({ scopedWorkflowOriginReport: WorkflowOriginDaemonWorkerOfferSchema }),
});

function createScopedReportSource(home: Parameters<typeof readScopedSessionHomeAuthority>[0], sessionId: string) {
  const path = bindScopedWorkflowOriginReportPath(sessionId);
  const call = async (authority: NonNullable<Awaited<ReturnType<typeof readScopedSessionHomeAuthority>>>['authority'],
    body: ScopedWorkflowOriginReportRequest, signal: AbortSignal) => {
    const headers = await authorizeScopedSessionRuntimeCall(authority, sessionId, signal);
    if (!headers) throw new Error('workflow_origin_delivery_unavailable');
    const response = await axios.post<unknown>(`${authority.projection.serverHttpBaseUrl}${path}`, body, {
      headers, signal, maxRedirects: 0,
      // Older Homes have no scoped report endpoint. Keep the existing requester input path available.
      validateStatus: status => status === 200 || status === 404,
    });
    return ScopedWorkflowOriginReportResponseSchema.parse(response.status === 404 ? {} : response.data);
  };
  return {
    async readReport(cursor: string | undefined, signal: AbortSignal) {
      const kept = await readKeptScopedSession(sessionId);
      const scope = kept && await openKeptScopedSession(kept, home, signal);
      const opened = scope?.opened;
      if (!scope || !opened || opened.material.mode !== 'e2ee') return {};
      try {
        const crypto = resolveSessionTransportContextFromMaterial(opened);
        if (!crypto.ok || crypto.mode !== 'e2ee') return {};
        try {
          const { report, nextCursor } = await call(scope.authority, { operation: 'pull', ...(cursor ? { cursor } : {}) }, signal);
          if (!report) return { nextCursor };
          const stored = storedReportSchema.parse(openSessionMessageContent({ ...crypto, content: report.content }));
          const worker = stored.meta.scopedWorkflowOriginReport;
          if (stored.content.data.id !== workflowOriginReportLocalId(report.runId, report.revision)
            || worker.update.workerId !== report.runId || worker.revision !== report.revision
            || (worker.promptUpdate && worker.promptUpdate.workerId !== report.runId)) {
            throw new Error('workflow_delivery_binding_mismatch');
          }
          return { worker: { ...worker, stored: true as const }, nextCursor };
        } finally {
          crypto.ctx.encryptionKey.fill(0);
        }
      } finally {
        opened.material.dataEncryptionKey.fill(0);
      }
    },
    async confirm(operation: 'current' | 'ack', runId: string, revision: number, signal: AbortSignal) {
      const kept = await readKeptScopedSession(sessionId);
      const signed = kept && await readScopedSessionHomeAuthority(home, kept.scopedSessionRequester);
      if (!signed) return false;
      return (await call(signed.authority, { operation, runId, revision }, signal)).current === true;
    },
  };
}
