import * as React from 'react';
import { requestSaveFile } from '@/sync/runtime/files/requestSaveFile';
import type { DeploymentReceiptLogFactV1 } from '@happier-dev/deployments';
import type { PluginUiHostReadReferenceV1 } from '@happier-dev/protocol/plugins/ui/client';
import type { LogViewerControlsV1 } from '@happier-dev/forge-ci/ui';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { MachineServiceFirstLogRead } from '@/components/machines/services/useMachineServiceFirstLogRead';
import { useNativeLogViewer } from '@/components/machines/services/useMachineServiceLogViewer';
import type { createDeploymentActions } from './deploymentActions';

export type DeploymentReadLogs = ReturnType<
  typeof createDeploymentActions
>['readLogs'];
export type DeploymentLogReference = DeploymentReceiptLogFactV1['reference'] & Readonly<{ ref?: string }>;
type FollowReference = Extract<
  PluginUiHostReadReferenceV1,
  { hostRead: 'deployments.logs' }
>;

function readError(error: unknown) {
  const code =
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string'
      ? error.code
      : 'action_failed';
  return { code, message: 'deployments.logs.read' };
}

/**
 * One receipt's masked operation or step log (DEP-43). The Action owner reads the latest window, qualified by ref for a step;
 * while the step can still grow, the existing Account Resource follows that same read. Indexing, Find, last-good
 * lines and follow state are the shared native log viewer's. Download walks the finite pages of the same ref.
 */
export function useDeploymentStepLog(
  input: LogViewerControlsV1 &
    Readonly<{
      serverId: string;
      lifetime: ServerAccountScopeLifetime | null;
      reference: DeploymentLogReference | null;
      /** Follows a platform's build log, whose reference names no Machine. */
      controllerMachineId?: string;
      readLogs: DeploymentReadLogs | null;
      /** The step is still running: its log can grow, so Follow can attach. */
      followable: boolean;
      /** Nothing more will be written: the step, or a deploy that records no steps, has ended. */
      ended: boolean;
      active: boolean;
      fileName: string;
    }>,
) {
  const { reference, readLogs, serverId, lifetime, followable, ended } = input;
  const key = reference
    ? JSON.stringify([
        serverId,
        reference.deploymentId,
        reference.environmentId,
        reference.targetLinkId,
        reference.kind,
        reference.machineId,
        reference.installationId,
        reference.ref,
      ])
    : null;
  const active = input.active && reference !== null && readLogs !== null;
  const [record, setRecord] = React.useState<
    Readonly<{ key: string | null; state: MachineServiceFirstLogRead; readWhenEnded: boolean;
      lifetime: ServerAccountScopeLifetime | null }>
  >({ key, state: { kind: 'idle' }, readWhenEnded: false, lifetime });
  const generation = React.useRef(0);
  React.useEffect(
    () => () => {
      generation.current += 1;
      setRecord((previous) =>
        previous.state.kind === 'reading'
          ? { ...previous, state: { kind: 'idle' } }
          : previous,
      );
    },
    [key],
  );
  React.useEffect(() => {
    if (active) return;
    generation.current += 1;
    setRecord((previous) =>
      previous.state.kind === 'reading'
        ? { ...previous, state: { kind: 'idle' } }
        : previous,
    );
  }, [active]);
  const read = React.useCallback(async () => {
    if (!reference || !readLogs) return;
    const current = ++generation.current;
    setRecord({ key, state: { kind: 'reading' }, readWhenEnded: ended, lifetime });
    let state: MachineServiceFirstLogRead;
    try {
      const result = await readLogs({ ...reference, tail: true });
      state = result.ok
        ? { kind: 'read', value: result.logs, readAt: Date.now() }
        : {
            kind: 'failed',
            error: { code: result.error, message: 'deployments.logs.read' },
          };
    } catch (error) {
      state = { kind: 'failed', error: readError(error) };
    }
    if (current === generation.current) setRecord({ key, state, readWhenEnded: ended, lifetime });
  }, [key, reference, readLogs, ended, lifetime]);
  // Follow detaches when the log ends. Read its final tail while the viewer keeps its last good lines.
  const needsFinalTail = ended && record.key === key && record.state.kind !== 'idle' && !record.readWhenEnded;
  React.useEffect(() => {
    if (active && needsFinalTail) void read();
  }, [active, needsFinalTail, read]);
  // A newly selected step is unread in this render, before any reset effect can run.
  const first: MachineServiceFirstLogRead =
    needsFinalTail ? { kind: 'reading' } : record.key === key ? record.state : { kind: 'idle' };
  const page =
    first.kind === 'read' && first.value.kind === 'page'
      ? first.value.page
      : null;
  const pageSourceRevision = page?.sourceRevision ?? null;
  const latestReference = React.useRef(reference);
  latestReference.current = reference;
  const follow = React.useMemo<FollowReference | null>(
    () =>
      pageSourceRevision !== null && key !== null && latestReference.current && followable
        ? {
            hostRead: 'deployments.logs',
            input: { ...latestReference.current, serverId, tail: true },
            sourceRevision: pageSourceRevision,
          }
        : null,
    [key, pageSourceRevision, serverId, followable],
  );
  const logs = useNativeLogViewer({
    ...input,
    first,
    read,
    accountLifetime: lifetime,
    firstReadLifetime: record.lifetime,
    reference: follow,
    sourceKey: key ?? '',
    active,
    followable,
  });
  const latest = React.useRef({
    reference,
    readLogs,
    lifetime: input.lifetime,
    fileName: input.fileName,
  });
  latest.current = { reference, readLogs, lifetime: input.lifetime, fileName: input.fileName };
  /** The file Action owns the complete export; its source ref reuses deployments.logs.read. */
  const download = React.useCallback(async (): Promise<
    'saved' | 'canceled' | 'failed'
  > => {
    const { reference: target, readLogs: readPage, lifetime, fileName } = latest.current;
    if (!target || !readPage || !lifetime?.isCurrent()) return 'canceled';
    return (await requestSaveFile({ fileName, source: {
      kind: 'deploymentLog', reference: { ...target, serverId: lifetime.scope.serverId },
    } }, lifetime.scope)).status;
  }, []);
  return { ...logs, download };
}
