import { describe, expect, it } from 'vitest';
import { listActionSpecs } from './actionSpecs.js';
import { PluginInvocableActionIdSchema } from './pluginActionSurface.js';
import { bindHomeDomainActionHttpRequestV1, isHomeDomainActionIdV1,
  readHomeDomainActionErrorV1 } from './homeDomainActionFamily.js';
import { HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1 } from '../dataViews/hostedDataViewActionIdsV1.js';
import { HOSTED_DATA_VIEW_INVALIDATE_PATH_V1, HOSTED_DATA_VIEW_REMOVE_PATH_V1 } from '../dataViews/hostedDataViewActionsV1.js';

describe('hosted Data View Home Actions', () => {
  it('keeps invalidation invocable by its admitted plugin caller', () => {
    const id = HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1;
    const path = HOSTED_DATA_VIEW_INVALIDATE_PATH_V1;
    const spec = listActionSpecs().find(row => row.id === id);
    expect(spec).toMatchObject({ requiredAuthority: 'account_automation', executionPlacement: 'account',
      approval: { result: 'required', flow: 'blocking' }, serverTransport: { method: 'POST', path } });
    expect(spec?.surfaces).toMatchObject({ ui: false, voice: false, agent: false, mcp: false,
      cli: false, rpc: false, api: false, plugin: true });
    expect(spec?.pluginCallerPolicy).toEqual({ kind: 'caller' });
    expect(PluginInvocableActionIdSchema.parse(id)).toBe(id);
    if (!isHomeDomainActionIdV1(id)) throw new Error('Missing hosted invalidation Action');
    const body = { hostedDataViewId: 'hosted-1', viewRevision: 2 };
    expect(bindHomeDomainActionHttpRequestV1(id, body)).toMatchObject({ method: 'POST', path, body });
  });

  it('requires approval by default before removing hosted data', () => {
    const id = HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1;
    const spec = listActionSpecs().find(row => row.id === id);
    expect(spec).toMatchObject({ safety: 'danger', approval: { result: 'required', flow: 'blocking' } });
    if (!isHomeDomainActionIdV1(id)) throw new Error('Missing hosted removal Action');
    expect(bindHomeDomainActionHttpRequestV1(id, { viewArtifactId: 'artifact-1' })).toMatchObject({
      method: 'POST', path: HOSTED_DATA_VIEW_REMOVE_PATH_V1, body: { viewArtifactId: 'artifact-1' },
    });
  });

  it('omits reviewed publication from the Home and mounted-plugin Action catalogs', () => {
    const retiredActionId = 'dataViews.hosted.publish';
    expect.soft(listActionSpecs().map(row => row.id)).not.toContain(retiredActionId);
    expect.soft(isHomeDomainActionIdV1(retiredActionId)).toBe(false);
    expect(PluginInvocableActionIdSchema.safeParse(retiredActionId).success).toBe(false);
  });

  it.each(['offline_delivery_destination_mismatch', 'offline_delivery_requires_home_custody'])(
    'carries the delivery refusal %s from Home', code => {
      const refusal = { ok: false, code };
      expect(readHomeDomainActionErrorV1(refusal)).toEqual({ code, details: refusal });
    },
  );

  it('carries Home authorization and revision refusals as their typed domain codes', () => {
    expect(readHomeDomainActionErrorV1({ ok: false, code: 'data_view_access_denied' }))
      .toMatchObject({ code: 'data_view_access_denied' });
    expect(readHomeDomainActionErrorV1({ ok: false, code: 'data_view_revision_conflict' }))
      .toMatchObject({ code: 'data_view_revision_conflict' });
  });
});
