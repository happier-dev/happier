import { realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { readPaddedBase64DecodedLength } from '@happier-dev/plugin-sdk/protocol';
import { SPAWN_SESSION_ERROR_CODES } from '@happier-dev/plugin-sdk/sessions';
import { isPluginError, type PluginInvocationContext } from '@happier-dev/plugin-sdk';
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
import {
  buildOpenCodeAgentRuntimeDescriptorV1,
  readOpenCodeSessionMetadataRuntimeDescriptor,
  type OpenCodeNativeCliGeneration,
} from '../../../identity/runtimeDescriptor.js';
import { openCodeOneOffCommandArgs, type OpenCodeServerDialect } from '../../../runtime/server/dialect.js';
import {
  OpenCodeDialectUnknownError,
  resolveOpenCodeManagedServerDialect,
} from '../../../runtime/server/managedServerDialect.js';
import {
  readOpenCodeCliGeneration,
  readOpenCodeCliGenerationChoice,
  type OpenCodeCliGenerationChoice,
} from '../../../../protocol/runtimeDescriptorV1.js';
import { readOpenCodeAccountCliGeneration, resolveOpenCodeAccountCliGeneration } from '../../../runtime/mode.js';
import { resolveOpenCodeSystemToolId, type OpenCodeSystemToolId } from '../../../systemTool.js';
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
  sessionChoice?: OpenCodeNativeCliGeneration;
  sessionChoiceUpdatedAtMs?: number;
}>;

function sessionStateUpdatesForImportedSession(params: Readonly<{
  providerSessionId: string;
  backendMode: 'server';
  cliGeneration?: OpenCodeNativeCliGeneration;
  cliGenerationChoice?: OpenCodeCliGenerationChoice;
  serverBaseUrl?: string | null;
  serverBaseUrlExplicit?: boolean;
}>): AgentTerminalSessionStateUpdate[] {
  const runtimeDescriptor = buildOpenCodeAgentRuntimeDescriptorV1({
    backendMode: params.backendMode,
    cliGeneration: params.cliGeneration,
    cliGenerationChoice: params.cliGenerationChoice,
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
  cliGeneration?: OpenCodeNativeCliGeneration;
  cliGenerationChoice?: OpenCodeCliGenerationChoice;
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
        sessionStateUpdates: sessionStateUpdatesForImportedSession({
          ...session,
          providerSessionId: params.providerSessionId,
          // A separate server owns its native format. A local copy must reopen the generation that imported it.
          cliGeneration: params.cliGeneration,
          cliGenerationChoice: params.cliGenerationChoice,
        }),
      },
    },
  } as const;
}

type OpenCodeCommandContext = Readonly<{
  context: PluginInvocationContext;
  dialect: OpenCodeServerDialect;
  systemToolId: OpenCodeSystemToolId;
}>;

/** One command on the data that the started server reads, in the folder the conversation moves to. */
async function runOpenCodeSessionCommand(
  params: OpenCodeCommandContext,
  operation: 'import' | 'delete',
  operand: string,
): Promise<void> {
  const { exec } = params.context.services;
  const { executable } = await exec.systemTools.resolve({
    toolId: params.systemToolId,
    purpose: 'Import an OpenCode conversation from another computer',
  });
  const result = await exec.run({
    executable,
    args: [...(params.dialect === 'v2' ? ['session', operation] : [operation]), ...openCodeOneOffCommandArgs(params.dialect), operand],
    cwd: { root: 'workspace', relativePath: '' },
    ...(operation === 'import' ? { requiredFiles: [operand] } : {}),
    unsetEnvKeys: ['OPENCODE_DB'],
  }, { signal: params.context.signal });
  const { observed } = result.termination;
  if (observed.kind !== 'exit' || observed.exitCode !== 0) {
    throw new Error(Buffer.from(result.stderr).toString('utf8').trim() || 'OpenCode could not import the conversation');
  }
}

/** OpenCode imports from a file only. Its data stays where the started server reads it. */
async function importOpenCodeSession(params: OpenCodeCommandContext, exportJson: string): Promise<void> {
  const folder = createSecureTempDirectorySync({ prefix: 'opencode-handoff' });
  try {
    const file = join(folder.path, 'session.json');
    await writeFile(file, exportJson, { mode: 0o600 });
    await runOpenCodeSessionCommand(params, 'import', file);
  } finally {
    await cleanUpAfterHandoff(params.context, folder.cleanup);
  }
}

/** OpenCode 2 neither adds messages to a conversation it has nor changes its folder on import. */
async function replaceOpenCodeSession(
  params: OpenCodeCommandContext,
  sessionId: string,
  earlierExportJson: string,
  exportJson: string,
): Promise<void> {
  try {
    await runOpenCodeSessionCommand(params, 'delete', sessionId);
    await importOpenCodeSession(params, exportJson);
  } catch (error) {
    // Also when the person stopped the move: its signal must not stop the way back.
    const context = { ...params.context, signal: new AbortController().signal };
    await cleanUpAfterHandoff(context, async () => await importOpenCodeSession({ ...params, context }, earlierExportJson));
    throw error;
  }
}

async function isSameFolder(left: string | null, right: string): Promise<boolean> {
  if (left === null) return false;
  const [a, b] = await Promise.all([left, right].map(async path => await realpath(path).catch(() => path)));
  return a === b;
}

function isMissingAgent(error: unknown): boolean {
  return isPluginError(error) && error.code === SPAWN_SESSION_ERROR_CODES.AGENT_CLI_MISSING;
}

async function readSourceChoice(context: PluginInvocationContext, retainedChoice?: OpenCodeNativeCliGeneration) {
  return retainedChoice ?? await readAccountChoice(context) ?? 'auto';
}

async function readAccountChoice(context: PluginInvocationContext) {
  return resolveOpenCodeAccountCliGeneration(await readOpenCodeAccountCliGeneration(context.services.settings), false);
}

function probeTool(context: PluginInvocationContext, choice: OpenCodeNativeCliGeneration) {
  return resolveOpenCodeManagedServerDialect({
    exec: context.services.exec,
    systemToolId: resolveOpenCodeSystemToolId(choice),
    requireKnownGeneration: true,
    signal: context.signal,
  });
}

function isMissingTool(error: unknown): boolean {
  return isMissingAgent(error) || isPluginError(error)
    && error.code === 'plugin_exec_system_tool_unavailable'
    && error.data.diagnostics?.some(diagnostic => diagnostic.code === 'system_tool_missing') === true;
}

/** Preflight and import pick the same executable. Import carries its result into read-back and launch. */
async function selectTargetTool(
  context: PluginInvocationContext,
  dialect: OpenCodeServerDialect,
  sessionChoice?: OpenCodeNativeCliGeneration,
) {
  const accountChoice = await readAccountChoice(context);
  const choices = new Set([sessionChoice, accountChoice, 'auto', dialect === 'v2' ? 'v2' : 'stable'] as const);
  let firstMismatch: OpenCodeServerDialect | undefined;
  let missingAgent: unknown;
  for (const choice of choices) {
    if (choice === undefined) continue;
    try {
      const resolution = await probeTool(context, choice);
      if (resolution.dialect === dialect) return { ok: true, choice, resolution } as const;
      firstMismatch ??= resolution.dialect;
    } catch (error) {
      context.signal?.throwIfAborted();
      if (isMissingAgent(error)) missingAgent = error;
      else if (!(error instanceof OpenCodeDialectUnknownError) && !isMissingTool(error)) throw error;
    }
  }
  if (!firstMismatch && missingAgent) throw missingAgent;
  return { ok: false, message: firstMismatch ? describeGenerationMismatch(dialect, firstMismatch)
    : 'This computer could not identify an OpenCode version that can open the conversation.' } as const;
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
        const retained = readOpenCodeSessionMetadataRuntimeDescriptor(metadata);
        const choice = await readSourceChoice(context, retained?.cliGeneration);
        try {
          const { dialect } = await probeTool(context, choice);
          const sessionChoice = retained?.cliGenerationChoice?.value;
          return { available: true, bundleFormat: sessionChoice ? `${dialect}:${sessionChoice}` : dialect };
        } catch (error) {
          if (!(error instanceof OpenCodeDialectUnknownError)) throw error;
          // The source can still export from its running dialect; there is no version hint to send.
          return { available: true };
        }
      }
      // The guest check decides custody. The receiving preflight checks the installed generation once for everyone.
      if (guest || !bundleFormat || onServer) return { available: true };
      const [dialect, sessionChoice] = bundleFormat.split(':');
      if (dialect !== 'v1' && dialect !== 'v2') return { available: false, reasonCode: 'session_state_unsupported' };
      const target = await selectTargetTool(context, dialect, readOpenCodeCliGeneration(sessionChoice));
      return target.ok ? { available: true } : {
        available: false,
        reasonCode: 'session_state_unsupported',
        safeMessage: target.message,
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
        const source = readSessionSource(params.directory, affinity, params.environmentVariables !== undefined);
        const retained = readOpenCodeSessionMetadataRuntimeDescriptor(params.metadata);
        const sessionChoice = retained?.cliGenerationChoice;
        const choice = source.baseUrl ? undefined : await readSourceChoice(context, retained?.cliGeneration);
        const { exportJson } = await readOpenCodeSessionFromServer({
          context,
          source,
          ...(choice === undefined ? {} : { systemToolId: resolveOpenCodeSystemToolId(choice) }),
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
          ...(sessionChoice ? { sessionChoice: sessionChoice.value, sessionChoiceUpdatedAtMs: sessionChoice.updatedAtMs } : {}),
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
        const selected = source.baseUrl ? undefined
          : await selectTargetTool(context, incoming.dialect, readOpenCodeCliGeneration(bundle.sessionChoice));
        if (selected?.ok === false) return { ok: false, code: 'agent_version_unsupported', message: selected.message };
        const imported = importedSessionResult({
          providerSessionId: bundle.remoteSessionId,
          targetDirectory: params.targetDirectory,
          source,
          cliGeneration: selected?.choice,
          cliGenerationChoice: selected && readOpenCodeCliGenerationChoice({
            value: bundle.sessionChoice, updatedAtMs: bundle.sessionChoiceUpdatedAtMs,
          }),
        });
        const systemToolId = resolveOpenCodeSystemToolId(selected?.choice);
        const target = await readOpenCodeSessionFromServer({
          context,
          source,
          ...(selected ? { systemToolId, resolvedDialect: selected.resolution } : {}),
          sessionId: bundle.remoteSessionId,
        }).catch((error: unknown) => {
          if (!source.baseUrl) throw error;
          throw new Error(`This computer can't open the conversation on the OpenCode server ${source.baseUrl}: ${
            error instanceof Error ? error.message : 'no answer'}`, { cause: error });
        });
        if (target.exportJson !== null) {
          const present = readOpenCodeSessionExport(target.exportJson, bundle.remoteSessionId);
          const isBeginning = present?.messages.every((message, index) => message === incoming.messages[index]) ?? false;
          const isComplete = isBeginning && present?.messages.length === incoming.messages.length;
          // A server the person runs works in its own computer's folders.
          if (isComplete && (source.baseUrl
            || await isSameFolder(present?.directory ?? null, params.targetDirectory))) return imported;
          if (!isBeginning || (target.dialect === 'v2' && (source.baseUrl || target.hasChildren))) {
            return {
              ok: false,
              code: 'target_identity_conflict',
              message: isBeginning
                ? 'This computer has an earlier copy of this conversation, and OpenCode 2 can\'t continue it here with what changed'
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
        const command = { context, dialect: target.dialect, systemToolId };
        // OpenCode 1 adds the messages it doesn't have yet and moves the conversation to this folder.
        if (target.dialect === 'v2' && target.exportJson !== null) {
          await replaceOpenCodeSession(command, bundle.remoteSessionId, target.exportJson, exportJson);
        } else {
          await importOpenCodeSession(command, exportJson);
        }
        return imported;
      } catch (error) {
        if (isMissingAgent(error) || (isPluginError(error) && error.data.failureCause)) throw error;
        return {
          ok: false,
          code: 'target_import_failed',
          message: error instanceof Error ? error.message : 'OpenCode handoff import failed',
        };
      }
    },
} satisfies AgentRuntimeHandoffSurface;
