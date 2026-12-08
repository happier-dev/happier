import { expect, it } from 'vitest';
import { createSensitiveDiagnosticTextRedactor } from '@happier-dev/protocol/bugs/reports/redaction';
import { createActionExecuteFailureError, projectActionFailureCauseV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { readPluginActionError, type PluginActionInvocationResult } from '@happier-dev/protocol/plugins/actions/invocation';
import { projectTargetActionFailure } from './actionFailureProjection.js';
import { redactPluginInvocationResultData } from './actionResultRedaction.js';

it('carries an Action failure cause through the target failure projection', () => {
  const failureCause = projectActionFailureCauseV1(Object.assign(new Error('private'), { code: 'EACCES' }), 'plugins.development.prepare');
  const error = createActionExecuteFailureError({ ok: false, errorCode: 'plugin_change_failed', error: 'Plugin change failed', failureCause });
  const failure = readPluginActionError(error);
  expect(failure).not.toBeNull();
  if (!failure) throw new Error('Expected the canonical Action failure');
  const result = { status: 'failed' as const, ...failure };
  expect(projectTargetActionFailure(result)).toMatchObject({ data: { failureCause } });
});

it('reuses a clean admitted result without weakening baseline credential redaction', () => {
  const { redact } = createSensitiveDiagnosticTextRedactor();
  const clean = { status: 'executed' as const, value: { results: [{ rows: [{ name: 'alice' }] }] } };
  expect(projectTargetActionFailure(clean, redact)).toBe(clean);

  const bearer = 'Bearer a-credential-in-the-result';
  expect(redact(bearer)).not.toBe(bearer);
  const projected = projectTargetActionFailure({ status: 'executed', value: {
    clean: clean.value, [bearer]: { nested: [bearer] },
  } }, redact);
  expect(projected).toEqual({ status: 'executed', value: { clean: clean.value, [redact(bearer)]: {
    nested: [redact(bearer)],
  } } });
  if (projected.status !== 'executed' || projected.value === null || typeof projected.value !== 'object') {
    throw new Error('Expected redacted result');
  }
  expect(Reflect.get(projected.value, 'clean')).toBe(clean.value);
});

it('projects a typed leaf whose confidential echo was redacted as a schema-valid text value', () => {
  const secret = '9007199254740993';
  const redact = (value: string) => value.replaceAll(secret, '[REDACTED]');
  const result: PluginActionInvocationResult = { status: 'executed', value: { ok: true, results: [{ rows: [{ cells: [
    { type: 'text', value: `marker-${secret}` },
    { type: 'integer', value: secret },
    { type: 'integer', value: '42' },
    { type: 'partial', valueType: 'text', value: secret, encoding: 'utf8', range: { unit: 'utf8_bytes', offset: 0, length: 16, total: 16 } },
  ] }] }] } };
  expect(projectTargetActionFailure(result, redact)).toEqual({ status: 'executed', value: { ok: true, results: [{ rows: [{ cells: [
    { type: 'text', value: 'marker-[REDACTED]' },
    { type: 'text', value: '[REDACTED]' },
    { type: 'integer', value: '42' },
    { type: 'text', value: '[REDACTED]' },
  ] }] }] } });
});

it('keeps a confidential details operand inside a typed leaf whole-value redacted', () => {
  const redact = (value: string) => value.replaceAll('svc-secret', '[REDACTED]');
  const data = { details: { key: [{ column: 'id', value: { type: 'json', value: '{"t":"svc-secret","pii":"PRIVATE-OPERAND"}' } }] } };
  const projected = redactPluginInvocationResultData(data, redact, { paths: ['key.0.value.value'], nonStringPaths: [] });
  expect(JSON.stringify(projected)).not.toContain('PRIVATE-OPERAND');
  expect(projected).toEqual({ details: { key: [{ column: 'id', value: { type: 'json', value: '[REDACTED]' } }] } });
});
