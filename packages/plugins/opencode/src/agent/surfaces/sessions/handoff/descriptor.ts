import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { readPaddedBase64DecodedLength } from '@happier-dev/plugin-sdk/protocol';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { createSecureTempDirectorySync } from '@happier-dev/plugin-sdk/fs';
import {
  type AgentRuntimeHandoffSurface,
  type AgentTerminalSessionStateUpdate,
} from '@happier-dev/plugin-sdk/agents/runtime';

import { isNativeOpenCodeSessionId } from '../../../identity/session.js';
import {
  buildOpenCodeSessionEnvironmentVariables,
  readOpenCodeSessionAffinityFromMetadata,
  type OpenCodeSessionAffinity,
} from '../../../identity/affinity.js';
import { buildOpenCodeAgentRuntimeDescriptorV1 } from '../../../identity/runtimeDescriptor.js';
import type { OpenCodeServerDialect } from '../../../runtime/server/dialect.js';
import { OPEN_CODE_SYSTEM_TOOL_ID } from '../../../systemTool.js';
import { describeOpenedOpenCodeTranscriptSource, type OpenCodeExternalSessionSource } from '../external/client.js';
import {
  extractOpenCodeSessionHandoffAgentBundleRecords,
  readOpenCodeSessionExport,
} from './exportRecords.js';
import { cleanUpAfterHandoff, readOpenCodeSessionFromServer } from './sessionExport.js';

type OpenCodeSessionBundle = Readonly<{
  agentId: 'opencode';
  remoteSessionId: string;
  exportJsonBase64: string;
  affinity: OpenCodeSessionAffinity;
}>;

function sessionStateUpdatesForImportedSession(params: Readonly<{
  providerSessionId: string;
  backendMode: 'server';
  serverBaseUrl?: string | null;
  serverBaseUrlExplicit?: boolean;
}>): AgentTerminalSessionStateUpdate[] {
  const runtimeDescriptor = buildOpenCodeAgentRuntimeDescriptorV1({
    backendMode: params.backendMode,
    providerSessionId: params.providerSessionId,
    ...(params.serverBaseUrl ? { serverBaseUrl: params.serverBaseUrl } : {}),
    ...(params.serverBaseUrl && params.serverBaseUrlExplicit ? { serverBaseUrlExplicit: true } : {}),
  });

  return [
    {
      fieldId: 'identity.runtimeDescriptor',
      value: runtimeDescriptor,
    },
    {
      fieldId: 'identity.providerSessionId',
      value: params.providerSessionId,
    },
  ];
}

/** Where this conversation lives: the server the person runs, or OpenCode's own data on this computer. */
function readSessionSource(directory: string, affinity: OpenCodeSessionAffinity | undefined): OpenCodeExternalSessionSource {
  const source = describeOpenedOpenCodeTranscriptSource(
    directory,
    affinity?.serverBaseUrlExplicit && affinity.serverBaseUrl ? affinity.serverBaseUrl : undefined,
  );
  if (!source) throw new Error('The OpenCode server address of this conversation is not usable');
  return source;
}

function importedSessionResult(params: Readonly<{
  providerSessionId: string;
  targetDirectory: string;
  source: OpenCodeExternalSessionSource;
}>) {
  const session = {
    backendMode: 'server',
    ...(params.source.baseUrl ? { serverBaseUrl: params.source.baseUrl, serverBaseUrlExplicit: true } : {}),
  } as const;
  return {
    ok: true,
    value: {
      providerSessionId: params.providerSessionId,
      source: params.source,
      launch: {
        directory: params.targetDirectory,
        environmentVariables: buildOpenCodeSessionEnvironmentVariables(session),
        sessionStateUpdates: sessionStateUpdatesForImportedSession({ ...session, providerSessionId: params.providerSessionId }),
      },
    },
  } as const;
}

/** OpenCode imports from a file only. Its data stays where the started server reads it. */
async function importOpenCodeSession(params: Readonly<{
  context: PluginInvocationContext;
  dialect: OpenCodeServerDialect;
  exportJson: string;
}>): Promise<void> {
  const { exec } = params.context.services;
  const folder = createSecureTempDirectorySync({ prefix: 'opencode-handoff' });
  try {
    const file = join(folder.path, 'session.json');
    await writeFile(file, params.exportJson, { mode: 0o600 });
    const { executable } = await exec.systemTools.resolve({
      toolId: OPEN_CODE_SYSTEM_TOOL_ID,
      purpose: 'Import an OpenCode conversation from another computer',
    });
    const result = await exec.run({
      executable,
      // V2 otherwise starts OpenCode's own background service and leaves it running.
      args: params.dialect === 'v2' ? ['session', 'import', '--standalone', file] : ['import', file],
      cwd: { root: 'workspace', relativePath: '' },
      requiredFiles: [file],
      unsetEnvKeys: ['XDG_DATA_HOME', 'OPENCODE_DB'],
    }, { signal: params.context.signal });
    const { observed } = result.termination;
    if (observed.kind !== 'exit' || observed.exitCode !== 0) {
      throw new Error(Buffer.from(result.stderr).toString('utf8').trim() || 'OpenCode could not import the conversation');
    }
  } finally {
    await cleanUpAfterHandoff(params.context, folder.cleanup);
  }
}

export const openCodeHandoffSurface = {
    extractMediaScannableRecords: ({ bundle }) =>
      extractOpenCodeSessionHandoffAgentBundleRecords(bundle),
    exportBundle: async (params, context) => {
      const providerSessionId = params.sessionId;
      if (!isNativeOpenCodeSessionId(providerSessionId)) {
        return {
          ok: false,
          code: 'bundle_invalid',
          message: 'OpenCode handoff export requires a native OpenCode session id',
        };
      }

      try {
        const affinity = readOpenCodeSessionAffinityFromMetadata(params.metadata);
        const { exportJson } = await readOpenCodeSessionFromServer({
          context,
          source: readSessionSource(params.directory, affinity),
          sessionId: providerSessionId,
        });
        if (exportJson === null) {
          return { ok: false, code: 'handoff_failed', message: `OpenCode no longer has the conversation ${providerSessionId}` };
        }
        const bundle: OpenCodeSessionBundle = {
          agentId: 'opencode',
          remoteSessionId: providerSessionId,
          exportJsonBase64: Buffer.from(exportJson, 'utf8').toString('base64'),
          affinity,
        };
        return { ok: true, value: { bundle } };
      } catch (error) {
        return {
          ok: false,
          code: 'handoff_failed',
          message: error instanceof Error ? error.message : 'OpenCode handoff export failed',
        };
      }
    },
    importBundle: async (params, context) => {
      const bundle = params.bundle as Partial<OpenCodeSessionBundle>;
      if (bundle.agentId !== 'opencode' || typeof bundle.remoteSessionId !== 'string' || typeof bundle.exportJsonBase64 !== 'string') {
        return {
          ok: false,
          code: 'bundle_invalid',
          message: 'OpenCode handoff import received unsupported bundle',
        };
      }
      if (!isNativeOpenCodeSessionId(bundle.remoteSessionId)) {
        return {
          ok: false,
          code: 'bundle_invalid',
          message: 'OpenCode handoff import requires a native OpenCode session id',
        };
      }
      const exportJson = readPaddedBase64DecodedLength(bundle.exportJsonBase64) === null
        ? '' : Buffer.from(bundle.exportJsonBase64, 'base64').toString('utf8');
      const incoming = readOpenCodeSessionExport(exportJson, bundle.remoteSessionId);
      if (!incoming) {
        return {
          ok: false,
          code: 'bundle_invalid',
          message: 'The transferred OpenCode conversation is incomplete or damaged',
        };
      }

      try {
        const source = readSessionSource(params.targetDirectory, bundle.affinity);
        const imported = importedSessionResult({
          providerSessionId: bundle.remoteSessionId,
          targetDirectory: params.targetDirectory,
          source,
        });
        const target = await readOpenCodeSessionFromServer({
          context,
          source,
          sessionId: bundle.remoteSessionId,
        });
        if (target.exportJson !== null) {
          return readOpenCodeSessionExport(target.exportJson, bundle.remoteSessionId)?.messages === incoming.messages
            ? imported
            : {
              ok: false,
              code: 'target_identity_conflict',
              message: `This computer already has the OpenCode conversation ${bundle.remoteSessionId} with other messages`,
            };
        }
        if (source.baseUrl) {
          return {
            ok: false,
            code: 'target_import_failed',
            message: `The OpenCode server ${source.baseUrl} does not have this conversation`,
          };
        }
        if (target.dialect !== incoming.dialect) {
          const [from, to] = [incoming.dialect, target.dialect].map(dialect => dialect === 'v2' ? 'OpenCode 2' : 'OpenCode 1');
          return {
            ok: false,
            code: 'agent_version_unsupported',
            message: `This conversation was made with ${from}. The other computer has ${to}, which can't open it.`,
          };
        }
        await importOpenCodeSession({ context, dialect: target.dialect, exportJson });
        return imported;
      } catch (error) {
        return {
          ok: false,
          code: 'target_import_failed',
          message: error instanceof Error ? error.message : 'OpenCode handoff import failed',
        };
      }
    },
} satisfies AgentRuntimeHandoffSurface;
