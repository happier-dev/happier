import { isAbsolute } from 'node:path';

import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import type { PluginProcessResult } from '@happier-dev/plugin-sdk/exec';
import {
  getAgentExternalSessionsInvocationFailure as invocationFailure,
  type AgentExternalSessionsInvocation,
  type AgentExternalSessionNativeImportResult,
} from '@happier-dev/plugin-sdk/sessions/external';
import { parseSessionIdFromFileName } from '@happier-dev/plugin-sdk/sessions/file-stores';

import { OH_MY_PI_SESSION_FILE_STORE_DESCRIPTOR_V1 } from '../../../sessionFileStoreDescriptor.js';
import { OH_MY_PI_SYSTEM_TOOL_ID } from '../../../systemTool.js';

export const ohMyPiNativeImportFormat = {
  agent: { pluginId: 'happier.agent.claude', localId: 'claude' },
  sourceKind: 'claudeConfig',
} as const;

type ImportClaudeSessionInput = Pick<AgentExternalSessionsInvocation, 'exec' | 'signal' | 'deadlineAtMs'> & Readonly<{
  sourceFilePath: string;
  checkout: string;
  beforeWrite(): Promise<void>;
  targetSource: Readonly<{ kind: 'ohMyPiAgentDir'; agentDir: string }>;
}>;

/** Convert an admitted local Claude transcript to the admitted Oh My Pi file store. */
export async function importClaudeSessionIntoOhMyPi(
  input: ImportClaudeSessionInput,
): Promise<AgentExternalSessionNativeImportResult> {
  const stopped = invocationFailure(input);
  if (stopped) return stopped;
  const { checkout, exec, signal, sourceFilePath, targetSource } = input;
  let result: PluginProcessResult;
  try {
    const { executable } = await exec.systemTools.resolve({
      toolId: OH_MY_PI_SYSTEM_TOOL_ID,
      purpose: 'Import a saved Claude transcript into Oh My Pi',
      cwd: checkout,
      signal,
    });
    const stoppedBeforeWrite = invocationFailure(input);
    if (stoppedBeforeWrite) return stoppedBeforeWrite;
    await input.beforeWrite();
    result = await exec.run({
      executable,
      args: ['session', 'import-claude', sourceFilePath, '--cwd', checkout],
      cwd: checkout,
      requiredFiles: [sourceFilePath],
      env: { [OH_MY_PI_SESSION_FILE_STORE_DESCRIPTOR_V1.agentDirEnvVar]: targetSource.agentDir },
    }, { signal });
  } catch (error) {
    if (isPluginError(error) && error.code === 'plugin_exec_aborted') {
      return invocationFailure(input) ?? { ok: false, code: 'cancelled' };
    }
    throw error;
  }

  const { observed, requestedBy } = result.termination;
  if (requestedBy.kind === 'timeout') return { ok: false, code: 'timeout' };
  if (requestedBy.kind === 'abort' || requestedBy.kind === 'dispose') {
    return invocationFailure(input) ?? { ok: false, code: 'cancelled' };
  }
  if (observed.kind === 'failed') throw new PluginError(observed.diagnostic);
  if (observed.kind !== 'exit' || observed.exitCode !== 0) {
    return { ok: false, code: 'agent_error', message: 'Oh My Pi could not import the Claude transcript.' };
  }

  // The native command prints one absolute journal path. The link identity owner
  // matches that exact file's header and checks the path inside the target store.
  const sessionFilePath = new TextDecoder().decode(result.stdout).replace(/\r?\n$/u, '');
  const remoteSessionId = result.stdoutTruncated || /[\0\r\n]/u.test(sessionFilePath) || !isAbsolute(sessionFilePath)
    ? null
    : parseSessionIdFromFileName(sessionFilePath);
  if (!remoteSessionId) {
    return { ok: false, code: 'native_import_no_identity' };
  }
  return {
    ok: true,
    value: { remoteSessionId, source: { ...targetSource, sessionFilePath }, linkData: {} },
  };
}
