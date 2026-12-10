import { describe, expect, it } from 'vitest';
import { listActionSpecs } from './actionSpecs.js';
import { PluginInvocableActionIdSchema } from './pluginActionSurface.js';
import { bindHomeDomainActionHttpRequestV1, isHomeDomainActionIdV1,
  readHomeDomainActionErrorV1 } from './homeDomainActionFamily.js';
import { HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, HOSTED_DATA_VIEW_PUBLISH_ACTION_ID_V1, HOSTED_DATA_VIEW_REMOVE_ACTION_ID_V1 } from '../dataViews/hostedDataViewActionIdsV1.js';
import { HOSTED_DATA_VIEW_INVALIDATE_PATH_V1, HOSTED_DATA_VIEW_PUBLISH_PATH_V1, HOSTED_DATA_VIEW_REMOVE_PATH_V1 } from '../dataViews/hostedDataViewActionsV1.js';

describe('hosted Data View Home Actions', () => {
  it('binds publication and invalidation to their Home routes with admitted requester authority', () => {
    for (const [id, path] of [
      [HOSTED_DATA_VIEW_PUBLISH_ACTION_ID_V1, HOSTED_DATA_VIEW_PUBLISH_PATH_V1],
      [HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1, HOSTED_DATA_VIEW_INVALIDATE_PATH_V1],
    ] as const) {
      expect(isHomeDomainActionIdV1(id)).toBe(true);
      const spec = listActionSpecs().find(row => row.id === id);
      expect(spec).toMatchObject({ requiredAuthority: 'account_automation', executionPlacement: 'account',
        approval: { result: 'required', flow: 'blocking' }, serverTransport: { method: 'POST', path } });
      expect(spec?.surfaces).toMatchObject({ ui: false, voice: false, agent: false, mcp: false,
        cli: false, rpc: false, api: false, plugin: true });
      expect(spec?.pluginCallerPolicy).toEqual({ kind: 'caller' });
      expect(PluginInvocableActionIdSchema.parse(id)).toBe(id);
      if (!isHomeDomainActionIdV1(id)) throw new Error(`Missing Home Action: ${id}`);
      const request = bindHomeDomainActionHttpRequestV1(id, id === HOSTED_DATA_VIEW_INVALIDATE_ACTION_ID_V1
        ? { hostedDataViewId: 'hosted-1', viewRevision: 2 }
        : { id: 'hosted-1', viewArtifactId: 'artifact-1', viewRevision: 1,
          sourceJson: JSON.stringify({ kind: 'analytics_view', definition: { operation: 'trend', input: { metric: 'orders' } } }),
          consent: { cloudMayReadSource: true } });
      expect(request).toMatchObject({ method: 'POST', path });
    }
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

  it('hides SQL and credential operands from approval and observed Action input', () => {
    const spec = listActionSpecs().find(row => row.id === HOSTED_DATA_VIEW_PUBLISH_ACTION_ID_V1);
    expect(spec).toBeDefined();
    expect(spec?.approvalInputCustody).toBe('live_only');
    const input = { id: 'hosted-1', viewArtifactId: 'artifact-1', viewRevision: 1,
      sourceJson: JSON.stringify({ kind: 'database_query', savedQuery: { ownerAccountId: 'owner-1', rowId: 'query-1', revision: 1 },
        contentDigest: 'digest-1', engine: 'postgresql', credentialResourceId: 'secret-resource-1', credentialRevision: 1,
        definition: { connectionRef: { ownerAccountId: 'owner-1', connectionId: 'connection-1' },
          statement: { sql: 'SELECT private_value FROM secrets', parameters: [{ type: 'text', value: 'private-value' }] },
          parameters: [{ name: 'private-parameter', defaultValue: { type: 'text', value: 'private-default' } }] } }),
      deliveryIntent: 'alert',
      consent: { cloudMayReadSource: true, cloudMayReadDatabaseLogin: true,
        deliveryBinding: { connectionId: 'private-channel', connectionRevision: 1,
          destinationDigest: 'a'.repeat(64), credentialResourceId: 'private-bot', credentialRevision: 2 } } };
    const observed = JSON.stringify(spec?.projectObservationInput?.(input));
    const approval = JSON.stringify(spec?.approvalPresentation?.projectInput?.(input));
    for (const projection of [observed, approval]) {
      expect(projection).not.toContain('sourceJson');
      expect(projection).not.toContain('SELECT private_value');
      expect(projection).not.toContain('private-value');
      expect(projection).not.toContain('private-default');
      expect(projection).not.toContain('private-parameter');
      expect(projection).not.toContain('secret-resource-1');
      expect(projection).not.toContain('connection-1');
      expect(projection).not.toContain('private-channel');
      expect(projection).not.toContain('private-bot');
      expect(projection).not.toContain('a'.repeat(64));
    }
  });

  it('carries Home authorization and revision refusals as their typed domain codes', () => {
    expect(readHomeDomainActionErrorV1({ ok: false, code: 'data_view_access_denied' }))
      .toMatchObject({ code: 'data_view_access_denied' });
    expect(readHomeDomainActionErrorV1({ ok: false, code: 'data_view_revision_conflict' }))
      .toMatchObject({ code: 'data_view_revision_conflict' });
  });
});
