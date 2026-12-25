import * as React from 'react';
import type { DeploymentEnvironmentDefinitionV1, DeploymentSourceIntentV1 } from '@happier-dev/deployments/contracts/v1';
import type { DeploymentReadDemandV1 } from '@happier-dev/deployments';
import type { ScmLogListResponse, ScmRevisionRangeV1 } from '@happier-dev/protocol/scm';
import { readRpcErrorCode } from '@happier-dev/protocol/rpcErrors';
import { readUiScmActionFailure } from '@/sync/ops/scm/scmActionInvocation';
import { machineScmLogList } from '@/sync/ops/scm/machineScm';
import type { WorkspaceRefV1 } from '@/sync/domains/workspaces/workspaceRefModel';

type DeploymentRepositoryComparisonScope = Readonly<{
  workspaceRef?: WorkspaceRefV1 | null;
  serverId: string;
  accountId: string;
  demand: DeploymentReadDemandV1;
}>;

export type DeploymentRepositoryComparisonInput = DeploymentRepositoryComparisonScope & Readonly<{
  source: Pick<Extract<DeploymentSourceIntentV1, { kind: 'repository' }>, 'projectSourceId' | 'sourceRevision' | 'sha'>;
  current: DeploymentEnvironmentDefinitionV1 | null;
}>;

export type DeploymentRepositoryComparisonState = Readonly<{
  comparison: Readonly<{ range: ScmRevisionRangeV1; history: ScmLogListResponse }> | null;
  history: ScmLogListResponse['revisionRange'] | null | undefined;
  proven: boolean;
  pending: boolean;
  unavailable: boolean;
  /** The checkout's Machine could not be read (it isn't answering, or the read failed), as distinct from history that doesn't match. */
  unreadable: Readonly<{ code: string | null }> | null;
  newerCommitCount: number | null;
  newerCommitWaiting: boolean;
  refresh: () => void;
}>;

/** One demanded SCM read proves the revision range for the selected checkout. */
export function useDeploymentRepositoryComparison(props: DeploymentRepositoryComparisonInput
  | (DeploymentRepositoryComparisonScope & Readonly<{ range: ScmRevisionRangeV1 }>)): DeploymentRepositoryComparisonState {
  const [refresh, setRefresh] = React.useState(0);
  const [response, setResponse] = React.useState<Readonly<{ requestIdentity: string; value: NonNullable<DeploymentRepositoryComparisonState['comparison']> }> | null>(null);
  const [pending, setPending] = React.useState(false);
  const [unavailable, setUnavailable] = React.useState(false);
  const [unreadable, setUnreadable] = React.useState<DeploymentRepositoryComparisonState['unreadable']>(null);
  const workspace = props.workspaceRef;
  const machineId = workspace?.machineId;
  const rootPath = workspace?.rootPath;
  const sourceRef = 'current' in props && props.current?.kind === 'repository' ? props.current.ref : null;
  const baseOid = 'range' in props ? props.range.baseOid : props.source.sha;
  const headOid = 'range' in props ? props.range.headOid : null;
  const requestIdentity = machineId && rootPath && (sourceRef || headOid)
    ? JSON.stringify([props.serverId, props.accountId, 'source' in props && props.source.projectSourceId,
      'source' in props && props.source.sourceRevision, workspace?.id, workspace?.source?.sourceId,
      workspace?.source?.revision, machineId, rootPath, baseOid, sourceRef, headOid]) : null;
  const settledRef = React.useRef<Readonly<{ requestIdentity: string; refresh: number }> | null>(null);
  const comparison = response?.requestIdentity === requestIdentity ? response.value : null;
  React.useEffect(() => {
    const selector = headOid ? { revisionRange: { kind: 'revisionRange' as const, baseOid, headOid } }
      : sourceRef ? { revisionRangeFromRef: { baseOid, headRef: sourceRef } } : null;
    if (!machineId || !rootPath || !selector || requestIdentity === null) {
      settledRef.current = null;
      setResponse(null);
      setPending(false);
      setUnavailable(false);
      setUnreadable(null);
      return;
    }
    if (!props.demand.mounted || !props.demand.visible) return;
    if (settledRef.current?.requestIdentity === requestIdentity && settledRef.current.refresh === refresh) {
      return;
    }
    const abort = new AbortController();
    const options = { serverId: props.serverId, accountId: props.accountId, signal: abort.signal };
    setPending(true);
    void (async () => {
      try {
        const history = await machineScmLogList(machineId, { cwd: rootPath, ...selector }, options);
        if (abort.signal.aborted) return;
        if (!history.success) {
          settledRef.current = null;
          setResponse(null);
          setUnavailable(true);
          setUnreadable({ code: readUiScmActionFailure(history)?.errorCode ?? history.errorCode ?? null });
          return;
        }
        setUnreadable(null);
        const echoed = history.revisionRange;
        if (!echoed || echoed.baseOid !== baseOid || (headOid ? echoed.headOid !== headOid : echoed.headRef !== sourceRef)) {
          settledRef.current = null; setResponse(null); setUnavailable(true); return;
        }
        const range: ScmRevisionRangeV1 = { kind: 'revisionRange', baseOid: echoed.baseOid, headOid: echoed.headOid };
        settledRef.current = { requestIdentity, refresh };
        setResponse({ requestIdentity, value: { range, history } });
        setUnavailable(false);
      } catch (error) {
        if (abort.signal.aborted) return;
        settledRef.current = null;
        setResponse(null);
        setUnavailable(true);
        setUnreadable({ code: readUiScmActionFailure(error)?.errorCode ?? readRpcErrorCode(error) ?? null });
      } finally {
        if (!abort.signal.aborted) setPending(false);
      }
    })();
    return () => abort.abort();
  }, [machineId, rootPath, sourceRef, baseOid, headOid, props.serverId, props.accountId, props.demand.mounted, props.demand.visible, requestIdentity, refresh]);
  const history = comparison?.history.success ? comparison.history.revisionRange : null;
  const proven = history?.historyComplete === true;
  const newerCommitCount = proven && history.graphRelation === 'equal' ? 0
    : proven && history.graphRelation === 'forward' ? history.totalCount ?? null : null;
  const newerCommitWaiting = newerCommitCount !== null && newerCommitCount > 0;
  const refreshComparison = React.useCallback(() => setRefresh(value => value + 1), []);
  return { comparison, history, proven, pending, unavailable, unreadable, newerCommitCount, newerCommitWaiting, refresh: refreshComparison };
}
