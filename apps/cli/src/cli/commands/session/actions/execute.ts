import chalk from 'chalk';
import { randomUUID } from 'node:crypto';

import type { StoredCredentials } from '@/persistence';
import type { createCliActionExecutorFromCredentials } from '@/session/actions/createCliActionExecutorFromCredentials';
import { wantsJson, printJsonEnvelope, writeJsonStdout } from '@/cli/output/jsonEnvelope';
import { invalidCommandArguments, hasFlag, readCommandPositionals, readFlagValue, readRawFlagValue } from '@/cli/commands/shared/argvFlags';
import { SESSION_HELP_LINES } from '@/cli/commands/session/shared/sessionCommandUsage';
import { assertSessionCommandArguments } from '@/cli/commands/session/shared/assertSessionCommandArguments';
import { ExternalActionRequestIdV1Schema } from '@happier-dev/protocol/actions/externalActionApi';
import type { ActionId, ActionExecutorContext } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { formatCliActionFailureText, projectCliActionFailure } from '@/cli/commands/session/shared/normalizeActionExecuteResult';
import {
  resolveServerHttpBaseUrl,
  runWithServerHttpBaseUrl,
} from '@/api/client/serverHttpBaseUrl';
import { cmd, fail } from '@happier-dev/cli-common/output';
import { hasSessionMcpContext } from '@/mcp/runtime/sessionMcpLocalContext';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

type CliActionExecutorLike = Pick<ReturnType<typeof createCliActionExecutorFromCredentials>, 'execute'>;

/** The named Session supplies what its own Agent's tools would: its id, and its Machine and folder where the Action defaults to them. */
async function withResolvedSessionInput(actionId: string, given: unknown, sessionId: string,
  location: Readonly<{ machineId?: string | null; rootPath?: string | null }>): Promise<unknown> {
  const { bindContextualActionToolInput } = await import('@happier-dev/protocol/actions/actionToolContext');
  const input = bindContextualActionToolInput({ actionId, input: given,
    context: { defaultSessionMachineId: location.machineId, defaultSessionRootPath: location.rootPath } });
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return input;
  }
  const { getActionContextualDefaults } = await import('@happier-dev/protocol/actions/actionSpecs');
  if (getActionContextualDefaults(actionId, input)?.sessionId !== 'current_session') {
    return input;
  }
  return { ...input, sessionId };
}

function parseInputJsonOrThrow(raw: string | null): unknown {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) {
    return {};
  }

  try {
    return JSON.parse(trimmed);
  } catch (error) {
    const err = new Error(error instanceof Error ? error.message : 'Invalid --input-json');
    (err as Error & { code?: string }).code = 'invalid_arguments';
    throw err;
  }
}

function hasSpawnNonce(details: unknown): boolean {
  return Boolean(details && typeof details === 'object'
    && (details as { accepted?: unknown }).accepted === true
    && typeof (details as { spawnNonce?: unknown }).spawnNonce === 'string'
    && (details as { spawnNonce: string }).spawnNonce.trim());
}

function readFailureCandidates(details: unknown): readonly string[] | undefined {
  if (!details || typeof details !== 'object' || Array.isArray(details)) return undefined;
  const candidates = (details as Readonly<Record<string, unknown>>).candidates;
  if (!Array.isArray(candidates) || !candidates.every((candidate) => typeof candidate === 'string')) {
    return undefined;
  }
  return candidates;
}

export async function cmdSessionActionsExecute(
  argv: string[],
  deps: Readonly<{ readCredentialsFn: () => Promise<StoredCredentials | null> }>,
): Promise<void> {
  // Workflow flags and the Action's whole-input JSON are the complete grammar;
  // anything else fails here, before credentials or Session resolution.
  assertSessionCommandArguments(argv, {
    usage: `Usage: ${SESSION_HELP_LINES.actionsExecute}`,
    startIndex: 2,
    booleanFlags: ['--json', '--resume-action-request'],
    valueFlags: ['--input-json', '--action-request-id'],
    maxPositionals: 2,
  });
  const json = wantsJson(argv);
  const [idOrPrefix = '', actionId = ''] = readCommandPositionals(argv, {
    startIndex: 2,
    valueFlags: ['--input-json', '--action-request-id'],
  });
  const actionRequestId = readRawFlagValue(argv, '--action-request-id') ?? '';
  if (actionRequestId && !ExternalActionRequestIdV1Schema.safeParse(actionRequestId).success) {
    throw invalidCommandArguments('Invalid --action-request-id.');
  }
  const effectiveActionRequestId = actionRequestId || randomUUID();
  const resumeActionRequest = hasFlag(argv, '--resume-action-request');
  if (resumeActionRequest && !actionRequestId) {
    throw invalidCommandArguments('Invalid --resume-action-request without --action-request-id.');
  }
  if (!idOrPrefix || !actionId) {
    throw invalidCommandArguments(`Usage: ${SESSION_HELP_LINES.actionsExecute}`);
  }

  // In an Agent's shell the Agent asks, not the person: its own Session carries the request, as for every other command.
  const sessionMcp = hasSessionMcpContext();
  if (sessionMcp && resumeActionRequest) {
    throw invalidCommandArguments("--resume-action-request isn't available from an Agent's shell.");
  }
  const credentials = sessionMcp ? null : await deps.readCredentialsFn();
  if (!credentials && !sessionMcp) {
    if (json) {
      await printJsonEnvelope({ ok: false, kind: 'session_actions_execute', error: { code: 'not_authenticated' } });
      return;
    }
    console.error(fail(`Not signed in. Run ${cmd(`${readCliToolName()} auth login`)} first.`));
    process.exit(1);
  }

  // Pin identity and transport together for the complete command. Session
  // selectors and current-access projection negotiation must never drift to a
  // subsequently selected ambient Home while this invocation is in flight.
  const serverId = configuration.activeServerId;
  const serverHttpBaseUrl = resolveServerHttpBaseUrl();
  let sessionId: string;
  let executor: CliActionExecutorLike;
  let approvalContext: ActionExecutorContext = { serverId };
  let location: Readonly<{ machineId?: string | null; rootPath?: string | null }> = {};
  if (!credentials) {
    const { executeSessionMcpAction } = await import('@/cli/commands/toolsSessionMcp');
    sessionId = idOrPrefix;
    executor = { execute: executeSessionMcpAction };
  } else if (credentials.credentialProvenance === 'api_token') {
    const { createCliActionExecutorFromCredentials } = await import('@/session/actions/createCliActionExecutorFromCredentials');
    // A PAT intentionally carries no Account E2EE material. Resolve only the
    // selector through the public Action transport, then let the daemon that
    // owns the Session execute the requested Action through that same adapter.
    const patExecutor = createCliActionExecutorFromCredentials({
      credentials,
      serverId,
      serverApiUrl: serverHttpBaseUrl,
    });
    const sessionTarget = await patExecutor.resolveSessionTarget(idOrPrefix);
    if (!sessionTarget.ok) {
      const failure = projectCliActionFailure({ errorCode: sessionTarget.code,
        ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}) });
      if (json) {
        await printJsonEnvelope({
          ok: false,
          kind: 'session_actions_execute',
          error: failure,
        });
        return;
      }
      throw new Error(failure.message ?? failure.code);
    }
    sessionId = sessionTarget.sessionId;
    executor = patExecutor;
  } else {
    const [
      { createCliActionExecutorFromCredentials },
      { enrichCliActionApprovalContext },
      { createDaemonApprovalExecutionOriginCurrentnessFromCredentials },
      { readSessionOwnerLocality, tryDecryptSessionOwnerMetadataView },
      { resolveSessionTransportContext },
      { ensureCliActionPolicySettings },
      { fetchServerFeaturesSnapshot },
    ] = await Promise.all([
      import('@/session/actions/createCliActionExecutorFromCredentials'),
      import('@/session/actions/enrichCliActionApprovalContext'),
      import('@/daemon/externalActions/daemonExternalActionTargetResolver'),
      import('@/session/transport/encryption/sessionEncryptionContext'),
      import('@/session/services/resolveSessionTransportContext'),
      import('@/session/actions/ensureCliActionPolicySettings'),
      import('@/features/serverFeaturesClient'),
    ]);
    await runWithServerHttpBaseUrl(
      serverHttpBaseUrl,
      async () => await ensureCliActionPolicySettings(credentials),
    );

    const serverFeaturesSnapshot = await fetchServerFeaturesSnapshot({
      serverUrl: serverHttpBaseUrl,
      token: credentials.token,
    });
    const sessionTarget = await runWithServerHttpBaseUrl(
      serverHttpBaseUrl,
      async () => await resolveSessionTransportContext({
        reason: 'session-action',
        credentials,
        idOrPrefix,
        actionRequestId: effectiveActionRequestId,
        serverFeaturesSnapshot,
      }),
    );
    if (!sessionTarget.ok) {
      const failure = projectCliActionFailure({ errorCode: sessionTarget.code,
        ...(sessionTarget.candidates ? { candidates: sessionTarget.candidates } : {}) });
      if (json) {
        await printJsonEnvelope({
          ok: false,
          kind: 'session_actions_execute',
          error: failure,
        });
        return;
      }
      throw new Error(failure.message ?? failure.code);
    }
    sessionId = sessionTarget.sessionId;
    const metadata = tryDecryptSessionOwnerMetadataView({ credentials,
      accountEncryptionMode: sessionTarget.accountEncryptionCurrentness.mode,
      rawSession: sessionTarget.rawSession });
    const locality = readSessionOwnerLocality({ metadata, rawSession: sessionTarget.rawSession });
    location = { machineId: locality?.machineId, rootPath: typeof metadata?.path === 'string' ? metadata.path : null };
    approvalContext = await enrichCliActionApprovalContext({
      context: approvalContext,
      machineId: locality?.machineId,
      fixedServerId: serverId,
      resolveServerFeaturesSnapshot: async () => serverFeaturesSnapshot,
    });
    const isApprovalExecutionOriginCurrent = locality?.machineId
      ? createDaemonApprovalExecutionOriginCurrentnessFromCredentials({
          credentials, machineId: locality.machineId, serverId, serverApiUrl: serverHttpBaseUrl,
          resolveServerFeaturesSnapshot: () => serverFeaturesSnapshot,
        })
      : undefined;
    // A bound CLI is still a credentialed caller, not the Session's live host.
    // Keep transport, policy and daemon materialization at the shared front door.
    executor = createCliActionExecutorFromCredentials({
      credentials, serverId, serverApiUrl: serverHttpBaseUrl,
      resolveServerFeaturesSnapshot: () => serverFeaturesSnapshot,
      isApprovalExecutionOriginCurrent,
    });
  }
  const input = await withResolvedSessionInput(
    actionId,
    parseInputJsonOrThrow(readFlagValue(argv, '--input-json')),
    sessionId,
    location,
  );
  const actionRes = await executor.execute(
    actionId as ActionId,
    input,
    {
      ...approvalContext,
      defaultSessionId: sessionId,
      surface: 'cli',
      ...(effectiveActionRequestId ? { actionRequestId: effectiveActionRequestId } : {}),
      ...(resumeActionRequest ? { resumeActionRequest: true } : {}),
    },
  );
  if (!actionRes.ok) {
    const candidates = readFailureCandidates(actionRes.details);
    const isAmbiguousSpawn = hasSpawnNonce(actionRes.details);
    const failure = { ...actionRes, errorMessage: actionRes.error, ...(candidates ? { candidates } : {}) };
    const projected = projectCliActionFailure(failure, undefined, { actionId });
    if (json) {
      await printJsonEnvelope({
        ok: false,
        kind: 'session_actions_execute',
        error: {
          ...projected,
          ...(isAmbiguousSpawn && effectiveActionRequestId
            ? { actionRequestId: effectiveActionRequestId }
            : {}),
        },
      });
      return;
    }
    const retryHint = isAmbiguousSpawn && effectiveActionRequestId && !sessionMcp
      ? `Retry with --action-request-id ${effectiveActionRequestId} --resume-action-request.`
      : '';
    const { message, ...failureFields } = projected;
    throw Object.assign(new Error(formatCliActionFailureText(message, failure, { actionId, suffix: retryHint })), failureFields);
  }

  const successPayload = actionRes.result;

  if (json) {
    await printJsonEnvelope({
      ok: true,
      kind: 'session_actions_execute',
      data: {
        sessionId,
        actionId,
        result: successPayload,
      },
    });
    return;
  }

  console.log(chalk.green('✓'), 'action executed');
  await writeJsonStdout({ sessionId, actionId, result: successPayload }, { pretty: true });
  const { printActionCliSuccessWarning } = await import('@/cli/actions/commandPresentation');
  await printActionCliSuccessWarning(actionId as ActionId, successPayload);
}
