import type { PluginDiagnosticData } from '@happier-dev/plugin-sdk';
import type { AgentAcpRuntimeDefinition, AgentSessionHostServices } from '@happier-dev/plugin-sdk/agents/runtime';
import { AgentRuntimeDiagnosticDataV1Schema, AgentRuntimeJsonValueV1Schema, AgentSessionRuntimeRetryV1Schema } from '@happier-dev/protocol/runtime/agentSessionV1';
import { redactBugReportSensitiveText } from '@happier-dev/protocol/bugs/reports/redaction';
import { logger } from '@/ui/logger';

type UpdateCodec = NonNullable<AgentAcpRuntimeDefinition['sessionUpdates']>;
export type AcpSessionDiagnosticPublisher = Pick<AgentSessionHostServices['transcripts'], 'publishSessionEvent'>;

export function readAcpSessionRetryEvidence(value: unknown) {
  if (value === null) return null;
  const parsed = AgentSessionRuntimeRetryV1Schema.safeParse(value);
  if (parsed.success) return parsed.data;
  logger.debug('[ACP] Native session update projection returned invalid retry evidence');
  return undefined;
}

export function projectAcpSessionUpdate(
  codec: UpdateCodec | undefined,
  update: unknown,
): ReturnType<UpdateCodec['project']> {
  if (!codec) return null;
  const parsed = AgentRuntimeJsonValueV1Schema.safeParse(update);
  if (!parsed.success) return null;
  try {
    const projection = codec.project(parsed.data);
    if (projection?.retry === undefined) return projection;
    const { retry: nativeRetry, ...rest } = projection;
    const retry = readAcpSessionRetryEvidence(nativeRetry);
    return retry === undefined ? rest : { ...rest, retry };
  } catch (error) {
    logger.debug('[ACP] Native session update projection failed', error);
    return null;
  }
}

type TurnContext = Readonly<{ providerSessionId: string | null; turnText?: string }>;

export function projectAcpCompletedChildReplay(
  codec: UpdateCodec | undefined,
  result: Parameters<NonNullable<UpdateCodec['readCompletedChildReplay']>>[0],
): ReturnType<NonNullable<UpdateCodec['readCompletedChildReplay']>> {
  try {
    return codec?.readCompletedChildReplay?.(result) ?? null;
  } catch {
    logger.debug('[ACP] Completed child replay projection failed');
    return null;
  }
}

export function projectAcpToolChildObservations(
  codec: NonNullable<UpdateCodec['projectToolChildObservations']>,
  update: unknown,
  tool: Readonly<{ name: string; input: unknown }>,
): ReturnType<typeof codec> {
  const parsed = AgentRuntimeJsonValueV1Schema.safeParse(update);
  if (!parsed.success) return null;
  const input = AgentRuntimeJsonValueV1Schema.safeParse(tool.input);
  try {
    return codec(parsed.data, { name: tool.name, input: input.success ? input.data : undefined });
  } catch {
    logger.debug('[ACP] Native tool child observation projection failed');
    return null;
  }
}

export function projectAcpOutputDiagnostic(
  codec: UpdateCodec | undefined,
  text: string,
  turn: NonNullable<Parameters<NonNullable<UpdateCodec['projectOutputDiagnostic']>>[1]>,
) {
  return validateOutputDiagnostic(codec?.projectOutputDiagnostic?.(text, turn));
}

export function projectAcpOutputFailureNotice(
  codec: UpdateCodec | undefined,
  text: string,
  chunk: NonNullable<Parameters<NonNullable<UpdateCodec['projectOutputFailureNotice']>>[1]>,
) {
  return validateOutputDiagnostic(codec?.projectOutputFailureNotice?.(text, chunk));
}

function validateOutputDiagnostic(projected: PluginDiagnosticData | null | undefined) {
  if (!projected) return null;
  const parsed = AgentRuntimeDiagnosticDataV1Schema.safeParse(projected);
  if (!parsed.success) {
    logger.debug('[ACP] Native output projection returned an invalid diagnostic');
    return null;
  }
  return { ...parsed.data, ...(parsed.data.message === undefined ? {} : {
    message: redactBugReportSensitiveText(parsed.data.message),
  }) };
}

/** Validates and redacts an Agent's projection of native terminal evidence; a throwing projector supplies no evidence. */
export function projectAcpTerminalEvidence(
  codec: UpdateCodec | undefined,
  evidence: Parameters<NonNullable<UpdateCodec['projectTerminalEvidence']>>[0],
  turn?: TurnContext,
) {
  let projected: unknown;
  try {
    projected = codec?.projectTerminalEvidence?.(evidence, turn);
  } catch {
    logger.debug('[ACP] Native terminal evidence projection failed');
    return null;
  }
  if (!projected) return null;
  const parsed = AgentRuntimeDiagnosticDataV1Schema.safeParse(projected);
  if (!parsed.success) {
    logger.debug('[ACP] Native terminal evidence projection returned an invalid diagnostic');
    return null;
  }
  return { ...parsed.data, ...(parsed.data.message === undefined ? {} : {
    message: redactBugReportSensitiveText(parsed.data.message),
  }) };
}

export async function publishAcpSessionUpdateDiagnostic(
  projection: ReturnType<UpdateCodec['project']>,
  publisher: AcpSessionDiagnosticPublisher | undefined,
): Promise<void> {
  if (!publisher || !projection?.diagnostic) return;
  const parsed = AgentRuntimeDiagnosticDataV1Schema.safeParse(projection.diagnostic);
  if (!parsed.success) {
    logger.debug('[ACP] Native session update projection returned an invalid diagnostic');
    return;
  }
  const diagnostic = parsed.data;
  const message = redactBugReportSensitiveText(diagnostic.message ?? diagnostic.code);
  await publisher.publishSessionEvent({ type: 'message', message,
    diagnostic: { ...diagnostic, ...(diagnostic.message === undefined ? {} : { message }) } });
}
