import chalk from 'chalk';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { printJsonEnvelope, type CliOperationRequestIdentity, type SessionControlExitCode } from '@/cli/output/jsonEnvelope';

export type ApprovalRequestCreatedResult = Readonly<{
  kind: 'approval_request_created';
  artifactId: string;
}>;

export function isApprovalRequestCreatedResult(value: unknown): value is ApprovalRequestCreatedResult {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  return record.kind === 'approval_request_created'
    && typeof record.artifactId === 'string'
    && record.artifactId.trim().length > 0;
}

export async function tryHandleApprovalRequestCreated(params: Readonly<{
  envelopeKind: string;
  json: boolean;
  result: unknown;
  automationNotices?: ActionExecuteResult['automationNotices'];
  operationRequestIdentity?: CliOperationRequestIdentity;
  exitCode?: SessionControlExitCode;
}>): Promise<boolean> {
  if (!isApprovalRequestCreatedResult(params.result)) {
    return false;
  }

  if (params.json) {
    await printJsonEnvelope({ ok: true, kind: params.envelopeKind, data: params.result,
      ...(params.operationRequestIdentity ? { operationRequestIdentity: params.operationRequestIdentity } : {}),
      ...(params.automationNotices ? { automationNotices: params.automationNotices } : {}) });
    return true;
  }

  console.log(chalk.green('✓'), `approval requested: ${params.result.artifactId}. It waits for your approval in the Inbox of the Happier app.`);
  if (params.exitCode !== undefined) {
    process.exitCode = params.exitCode;
  }
  return true;
}
