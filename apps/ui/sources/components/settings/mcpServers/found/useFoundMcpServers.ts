import * as React from 'react';
import { MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1 } from '@happier-dev/protocol/mcp/servers/serverActionsV1';

import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { useMountedActionExecution } from '@/components/approvals/useMountedActionExecution';
import { useFoundMachineScans, type FoundMachineScanOf, type FoundMachineScanOutcome } from '@/sync/domains/capabilities/found/useFoundMachineScans';
import type { DaemonMcpServersDetectResponse } from '@happier-dev/protocol/mcp/servers/daemonRpcV1';
import { readRpcFailureCode } from '@/sync/ops/actions/rpcFailureCode';
import { useAccountSettingsScope } from '@/sync/store/settingsWriters';

const NOT_AVAILABLE = /RPC_METHOD_(NOT_AVAILABLE|NOT_FOUND)|unsupported_action/;

type FolderTarget = Readonly<{ machineId: string; path: string }>;
type McpFoundScan = FoundMachineScanOf<DaemonMcpServersDetectResponse>;
type FolderScan = Readonly<{ target: FolderTarget; scan: McpFoundScan }>;

function readFoundReceipt(receipt: ActionExecuteResult): Pick<McpFoundScan, 'result' | 'failure' | 'cause'> {
  if (!receipt.ok) {
    const failure = NOT_AVAILABLE.test(`${receipt.errorCode ?? ''} ${receipt.error ?? ''}`) ? 'older_machine' : 'failed';
    return { result: null, failure, cause: receipt.errorCode ?? null };
  }
  const response = MCP_SERVER_ACTION_OUTPUT_SCHEMAS_V1['mcp.found.list'].safeParse(receipt.result);
  return response.success && response.data.ok ? { result: response.data, failure: null, cause: null }
    : { result: null, failure: 'failed', cause: response.success && !response.data.ok ? response.data.errorCode : null };
}

export type FoundMcpServers = Readonly<{
  scope: ReturnType<typeof useAccountSettingsScope>;
  execution: ReturnType<typeof useMountedActionExecution>;
  scans: readonly FoundMachineScanOf<DaemonMcpServersDetectResponse>[];
  scan: (machineId: string) => Promise<void>;
  folder: FolderScan | null;
  scanFolder: (target: FolderTarget) => Promise<void>;
}>;

/**
 * MCP "Found on your machines" data (P7 §T6): one `mcp.found.list` per machine through the mounted Action
 * executor, whose ingress keeps each machine's last whole-machine result in the device-local warm cache. The
 * page reads that cache first, so a machine that is offline now keeps its last known servers, and a machine
 * whose read fails keeps its own failure. Adopt reuses the same executor.
 */
export function useFoundMcpServers(machineIds: readonly string[]): FoundMcpServers {
  const scope = useAccountSettingsScope();
  const execution = useMountedActionExecution(scope?.serverId ?? null);
  const { binding, execute, isCurrent } = execution;
  const scanOne = React.useCallback(
    async (machineId: string): Promise<FoundMachineScanOutcome> => {
      // The daemon owns the MCP discovery-source registry for that machine.
      const { failure, cause } = readFoundReceipt(await execute('mcp.found.list', { machineId }));
      return failure ? { failure, cause: cause ?? null } : null;
    },
    [execute],
  );
  const { scans, scan } = useFoundMachineScans('mcp_server', machineIds, scanOne);
  const [picked, setPicked] = React.useState<Readonly<{ binding: typeof binding; folder: FolderScan }> | null>(null);
  const inFlight = React.useRef<AbortController | null>(null);
  React.useEffect(() => () => {
    inFlight.current?.abort();
  }, [binding]);
  const scanFolder = React.useCallback(async (target: FolderTarget) => {
    if (!isCurrent()) return;
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const initial: McpFoundScan = { machineId: target.machineId, result: null, scanning: true, failure: null };
    setPicked({ binding, folder: { target, scan: initial } });
    let outcome: Pick<McpFoundScan, 'result' | 'failure' | 'cause'>;
    try {
      outcome = readFoundReceipt(await execute('mcp.found.list', { machineId: target.machineId, directory: target.path }, { signal: controller.signal }));
    } catch (error) {
      outcome = { result: null, failure: 'failed', cause: readRpcFailureCode(error) ?? null };
    }
    if (controller.signal.aborted || !isCurrent()) return;
    inFlight.current = null;
    setPicked({ binding, folder: { target, scan: { ...initial, ...outcome, scanning: false } } });
  }, [binding, execute, isCurrent]);
  return { scope, execution, scans, scan, scanFolder, folder: picked && picked.binding === binding && isCurrent() ? picked.folder : null };
}
