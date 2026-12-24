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
import { resolveOpenCodeManagedServerDialect } from '../../../runtime/server/managedServerDialect.js';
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

const OWN_SERVER_REFUSAL = 'A conversation on a separate OpenCode server can only be moved from and to your own computer.';
/** The conversation stays on a server the person runs; nothing is copied and no version has to read it. */
const SERVER_BUNDLE_FORMAT = 'server';

/** Where this conversation lives: the server the person runs, or OpenCode's own data on this computer. */
function readSessionSource(directory: string, affinity: OpenCodeSessionAffinity | undefined, ownHome: boolean): OpenCodeExternalSessionSource {
  // An address in the Session's details can be anybody's server on this computer.
  if (ownHome && affinity?.serverBaseUrlExplicit) {
    throw new Error(OWN_SERVER_REFUSAL);
  }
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
  /** Its folder comes with the environment of this call. */
  ownHome: boolean;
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
      unsetEnvKeys: params.ownHome ? ['OPENCODE_DB'] : ['XDG_DATA_HOME', 'OPENCODE_DB'],
    }, { signal: params.context.signal });
    const { observed } = result.termination;
    if (observed.kind !== 'exit' || observed.exitCode !== 0) {
      throw new Error(Buffer.from(result.stderr).toString('utf8').trim() || 'OpenCode could not import the conversation');
    }
  } finally {
    await cleanUpAfterHandoff(params.context, folder.cleanup);
  }
}

/** `null` when the installed OpenCode doesn't say what it is: the move itself then decides. */
async function readInstalledGeneration(context: PluginInvocationContext): Promise<OpenCodeServerDialect | null> {
  return await resolveOpenCodeManagedServerDialect({
    exec: context.services.exec,
    systemToolId: OPEN_CODE_SYSTEM_TOOL_ID,
    requireKnownGeneration: true,
    signal: context.signal,
  }).then(({ dialect }) => dialect, () => null);
}

function describeGenerationMismatch(from: string, to: OpenCodeServerDialect): string {
  const [source, target] = [from, to].map(dialect => dialect === 'v2' ? 'OpenCode 2' : 'OpenCode 1');
  return `This conversation was made with ${source}. The other computer has ${target}, which can't open it.`;
}

export const openCodeHandoffSurface = {
    evaluateAvailability: async ({ operation, metadata, bundleFormat, guest, ownHome }, context) => {
      // Without a home of the Session's own, reading and importing use the computer owner's OpenCode data.
      if (guest && !ownHome) {
        return {
          available: false,
          reasonCode: 'guest_unsupported',
          safeMessage: 'An OpenCode conversation can only be moved from and to your own computer.',
        };
      }
      const onServer = bundleFormat === SERVER_BUNDLE_FORMAT
        || (operation === 'exportBundle' && readOpenCodeSessionAffinityFromMetadata(metadata).serverBaseUrlExplicit === true);
      if (guest && onServer) return { available: false, reasonCode: 'guest_unsupported', safeMessage: OWN_SERVER_REFUSAL };
      if (operation === 'exportBundle') {
        if (onServer) return { available: true, bundleFormat: SERVER_BUNDLE_FORMAT };
        const generation = await readInstalledGeneration(context);
        return { available: true, ...(generation ? { bundleFormat: generation } : {}) };
      }
      if (!bundleFormat || onServer) return { available: true };
      const generation = await readInstalledGeneration(context);
      return generation === null || generation === bundleFormat ? { available: true } : {
        available: false,
        reasonCode: 'session_state_unsupported',
        safeMessage: describeGenerationMismatch(bundleFormat, generation),
      };
    },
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
          source: readSessionSource(params.directory, affinity, params.environmentVariables !== undefined),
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
        const ownHome = params.environmentVariables !== undefined;
        const source = readSessionSource(params.targetDirectory, bundle.affinity, ownHome);
        const imported = importedSessionResult({
          providerSessionId: bundle.remoteSessionId,
          targetDirectory: params.targetDirectory,
          source,
        });
        const target = await readOpenCodeSessionFromServer({
          context,
          source,
          sessionId: bundle.remoteSessionId,
        }).catch((error: unknown) => {
          if (!source.baseUrl) throw error;
          throw new Error(`This computer can't open the conversation on the OpenCode server ${source.baseUrl}: ${
            error instanceof Error ? error.message : 'no answer'}`, { cause: error });
        });
        if (target.exportJson !== null) {
          const present = readOpenCodeSessionExport(target.exportJson, bundle.remoteSessionId)?.messages;
          const isBeginning = present?.every((message, index) => message === incoming.messages[index]) ?? false;
          if (isBeginning && present?.length === incoming.messages.length) return imported;
          // OpenCode 1 adds the messages it doesn't have yet. OpenCode 2 changes nothing and still reports success.
          if (!isBeginning || target.dialect === 'v2') {
            return {
              ok: false,
              code: 'target_identity_conflict',
              message: isBeginning
                ? 'This computer has an earlier copy of this conversation, and OpenCode 2 can\'t add the newer messages to it'
                : `This computer already has the OpenCode conversation ${bundle.remoteSessionId} with other messages`,
            };
          }
        }
        if (source.baseUrl) {
          return {
            ok: false,
            code: 'target_import_failed',
            message: `The OpenCode server ${source.baseUrl} does not have this conversation`,
          };
        }
        if (target.dialect !== incoming.dialect) {
          return {
            ok: false,
            code: 'agent_version_unsupported',
            message: describeGenerationMismatch(incoming.dialect, target.dialect),
          };
        }
        await importOpenCodeSession({ context, dialect: target.dialect, exportJson, ownHome });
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
