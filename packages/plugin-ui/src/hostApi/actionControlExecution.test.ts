import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk';
import { normalizeStrictJsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { projectPluginActionControlExecutionV1, projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/actionSettlement';
const text = (_key: string, fallback?: string) => fallback ?? _key;
describe('original host control settlement', () => {
  it('copies readonly diagnostic JSON into the mutable failure envelope without aliasing its source', () => {
    const details = normalizeStrictJsonValue({ nested: [{ values: [null, true, 2, 'detail'] }], empty: [] });
    const execution = projectPluginActionRejectionV1(new PluginError({
      code: 'denied', diagnostics: [{ code: 'reason', severity: 'error', details }],
    }), text);
    expect(execution.status).toBe('error');
    if (execution.status !== 'error') throw new Error('Expected a refusal');
    const projected = execution.diagnostics?.[0]?.details;
    expect(projected).toEqual(details);
    expect(projected).not.toBe(details);
    expect(Object.isFrozen(projected)).toBe(false);
  });
  it('preserves success', () => {
    expect(projectPluginActionControlExecutionV1({ ok: true, result: { changed: true } }, text))
      .toEqual({ status: 'success', result: { changed: true } });
  });
  it('retains uncertainty when the host reports an attempted effect', () => {
    expect(projectPluginActionControlExecutionV1({ ok: false, errorCode: 'provider_failed', error: 'Lost result', effectAttempted: true,
      details: { requestId: 'press-3' } }, text)).toMatchObject({ status: 'outcomeUnknown', code: 'provider_failed', requestId: 'press-3' });
  });
  it('projects the author details from a contributed Action refusal', () => {
    const failureCause = { phase: 'resource.binding', errorClass: 'Error', errorCode: 'conflict', httpStatus: null } as const;
    const details = { resourceRef: 'saved-resource', resourceRevision: 3 };
    const error = new PluginError({ code: 'binding_failed', message: 'The resource was saved but not bound.',
      effectAttempted: true, failureCause, details });
    expect(projectPluginActionControlExecutionV1({ ok: false, errorCode: error.code, error: error.message,
      effectAttempted: true, failureCause, requestId: 'press-4', details: error.data }, text))
      .toMatchObject({ status: 'outcomeUnknown', code: error.code, requestId: 'press-4', failureCause, details });
  });
  it('says that a page call which was refused may already have had an effect', () => {
    const error = new PluginError({ code: 'binding_failed', message: 'The review was saved but not bound.', effectAttempted: true });
    expect(projectPluginActionRejectionV1(error, text)).toMatchObject({ status: 'error', code: 'binding_failed', effectAttempted: true });
  });
  it('keeps a host confirmation decline quiet in existing presenters', () => {
    expect(projectPluginActionControlExecutionV1({ ok: false, errorCode: 'approval_rejected', error: 'Declined' }, text))
      .toMatchObject({ status: 'error', code: 'plugin_action_current_intent_rejected' });
  });
  it('leaves stale-surface rebinding pending without a settled request identity', () => {
    expect(projectPluginActionControlExecutionV1({ ok: false, errorCode: 'stale_surface', requestId: 'retired', error: 'Rebinding' }, text))
      .toEqual({ status: 'pending' });
  });
  it('preserves typed refusal and request identity', () => {
    expect(projectPluginActionControlExecutionV1({ ok: false, errorCode: 'denied', error: 'Not permitted', details: { requestId: 'press-2' } }, text))
      .toMatchObject({ status: 'error', code: 'denied', message: 'Not permitted', requestId: 'press-2' });
  });

  it.each(['credential_scope_denied', 'deployment_access_denied', 'permission_denied', 'action_forbidden', 'plugin_resource_path_denied'])(
    'presents the existing denial sentence for %s and keeps the original code',
    code => {
      expect(projectPluginActionRejectionV1(new PluginError({ code }), text))
        .toMatchObject({ status: 'error', code, message: 'This isn’t allowed here.' });
    },
  );

  it('keeps a stale or missing target distinct from a denial', () => {
    expect(projectPluginActionRejectionV1(new PluginError({ code: 'expired_resource' }), text))
      .toMatchObject({ status: 'error', code: 'expired_resource', message: 'This page is out of date. Reopen it and try again.' });
    expect(projectPluginActionRejectionV1(new PluginError({ code: 'artifact_not_found' }), text))
      .toMatchObject({ status: 'error', code: 'artifact_not_found', message: 'Something went wrong' });
  });
});
