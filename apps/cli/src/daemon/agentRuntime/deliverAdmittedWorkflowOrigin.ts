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
  bootstrap: AdmittedRequesterSessionBootstrap;
  signal: AbortSignal;
  isCurrent: () => Promise<boolean>;
}>): Promise<AgentRuntimeDaemonServiceResponseV1> {
  const { demand, bootstrap, sessionId, machineId, serverHttpBaseUrl, signal } = params;
  const isCurrent = async () => await bootstrap.isCurrent(signal) && await params.isCurrent();
  const unavailable = { ok: false as const, error: {
    code: 'workflow_origin_delivery_unavailable', message: 'Workflow origin delivery is unavailable',
  } };
  if (!await isCurrent()) return unavailable;
  const reader = createWorkflowOriginDeliveryReader({
    accountId: bootstrap.attribution.accountId, originSessionId: sessionId, machineId,
    ...(demand.kind === 'page' ? { sessionEncryptionMode: demand.sessionEncryptionMode } : {}),
    storage: createWorkflowRunStorageClient({ token: bootstrap.credentials.token, machineId }),
    resolveEncryption: async signal => await resolveAutomationWorkerAccountEncryption({
      token: bootstrap.credentials.token, credentials: bootstrap.credentials, serverBaseUrl: serverHttpBaseUrl, signal,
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
