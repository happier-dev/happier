import { describe, expect, it } from 'vitest';

import {
  SHARED_SAVED_SECRET_ACTION_IDS_V1,
  SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1,
  SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1,
  SHARED_SAVED_SECRET_ACTION_PATHS_V1,
} from '../account/settings/savedSecretResourceActionsV1.js';
import { isSharedSavedSecretHomeActionIdV1 } from '../account/settings/savedSecretResourceActionIdsV1.js';
import { ActionIdSchema } from './actionIds.js';
import { ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES } from '../crypto/encryptedDataKeyEnvelopeFormatV1.js';
import { getActionSpec, listActionSpecs, PublicActionIdSchema, SignedRootActionIdSchema } from './actionSpecs.js';
import { bindHomeDomainActionHttpRequestV1 } from './homeDomainActionFamily.js';
import { resolveActionApprovalRouting } from './actionApprovalPolicy.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';

describe('Shared Saved Secret Action contracts', () => {
  it.each(['cli', 'agent', 'mcp'] as const)('offers a value-free reveal request on %s with configurable default Ask', surface => {
    const spec = getActionSpec('secrets.shared.reveal');
    const input = { ref: 'happier:shared-secret:v1:resource', expectedRevision: 3 };
    const context = { surface, authority: 'account_automation' } as const;
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input, context,
      settings: normalizeActionsSettingsV1({ v: 1 }) }).required).toBe(true);
    expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input, context,
      settings: normalizeActionsSettingsV1({ v: 1, approvalWaivedSurfaces: { [spec.id]: [surface] } }) }).required).toBe(false);
    expect(spec.outputSchema.safeParse({ status: 'hidden', historyEntryId: 'event', value: 'must-not-disclose' }).success).toBe(false);
    expect(spec.surfaces[surface]).toBe(true);
    if (surface === 'cli') {
      expect(spec.cli).toMatchObject({ acceptsServerId: true, commands: [{ path: ['secrets', 'shared', 'reveal'], visibility: 'canonical' }] });
    }
    if (surface === 'mcp') expect(spec.bindings?.mcpToolName).toBe('secrets_shared_reveal');
  });
  it('offers Reveal to the app and as a value-free default-Ask request to CLI/Agent/MCP; never to tokens', () => {
    const reveal = listActionSpecs().find(spec => spec.id === 'secrets.shared.reveal');
    expect(reveal).toBeDefined();
    expect(reveal?.surfaces).toMatchObject({ ui: true, cli: true, agent: true, mcp: true, rpc: false, voice: false, plugin: false, api: false });
    expect(reveal?.cli).toMatchObject({ acceptsServerId: true, commands: [{ path: ['secrets', 'shared', 'reveal'], visibility: 'canonical' }] });
    expect(SignedRootActionIdSchema.safeParse('secrets.shared.reveal').success).toBe(true);
    expect(PublicActionIdSchema.safeParse('secrets.shared.reveal').success).toBe(false);
    for (const id of ['account.password.enroll', 'account.password.change', 'account.password.remove', 'account.email.change.request']) {
      expect(SignedRootActionIdSchema.safeParse(id).success, id).toBe(false);
      expect(PublicActionIdSchema.safeParse(id).success, id).toBe(false);
    }
    expect(reveal?.serverTransport).toBeUndefined();
    expect(reveal?.inputSchema.safeParse({ ref: 'happier:shared-secret:v1:resource', expectedRevision: 3 }).success).toBe(true);
    expect(reveal?.inputSchema.safeParse({ ref: 'resource', expectedRevision: 3 }).success).toBe(false);
    expect(reveal?.outputSchema.safeParse({ status: 'hidden', historyEntryId: 'event' }).success).toBe(true);
    expect(reveal?.outputSchema.safeParse({ status: 'hidden', historyEntryId: 'event', value: 'secret-sentinel' }).success).toBe(false);
  });
  it.each([
    ['secrets.shared.disclosures.list', { resourceId: 'resource', cursor: 'cursor-1' }],
    ['secrets.shared.recipients.list', { resourceId: 'resource' }],
  ] as const)('offers %s to the app, Agent and MCP as a value-free answering-app read without default Ask', (id, input) => {
    const spec = getActionSpec(id);
    expect(spec).toMatchObject({ executionPlacement: 'client', safety: 'safe', sideEffectClass: 'read' });
    expect(spec.surfaces).toMatchObject({ ui: true, agent: true, mcp: true, cli: true, rpc: false, voice: false });
    expect(spec.cli).toMatchObject({ acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] });
    expect(spec.serverTransport).toBeUndefined();
    expect(spec.bindings?.mcpToolName).toBe(id.replaceAll('.', '_'));
    expect(spec.inputSchema.parse(input)).toEqual(input);
    expect(spec.inputSchema.safeParse({ ...input, value: 'secret-sentinel' }).success).toBe(false);
    for (const surface of ['agent', 'mcp'] as const) {
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input,
        context: { surface, authority: 'account_automation' }, settings: normalizeActionsSettingsV1({ v: 1 }) }).required, surface).toBe(false);
    }
  });
  it('keeps disclosure history and recipient readiness results free of values and key material', () => {
    const history = getActionSpec('secrets.shared.disclosures.list').outputSchema;
    const entry = { id: 'event', ref: 'happier:shared-secret:v1:resource', resourceRevision: 3, actorDisplayName: 'Ada',
      deviceId: 'device', createdAt: '2026-11-20T00:00:00.000Z', actorIsSelf: false, outcome: 'displayed',
      copyOutcome: null, copyRequestedAt: null };
    expect(history.safeParse({ items: [entry], nextCursor: null }).success).toBe(true);
    expect(history.safeParse({ items: [{ ...entry, value: 'secret-sentinel' }], nextCursor: null }).success).toBe(false);
    const recipients = getActionSpec('secrets.shared.recipients.list').outputSchema;
    const account = { kind: 'account', accountId: 'recipient', firstName: null, lastName: null, username: null, avatarUrl: null };
    expect(recipients.safeParse({ resourceId: 'resource', revision: 3, recipients: [
      { account, readiness: { status: 'available' }, envelopeStatus: 'prepared' },
      { account: { ...account, accountId: 'plain' }, readiness: { status: 'unavailable', reason: 'plain_account' }, envelopeStatus: 'missing' },
    ] }).success).toBe(true);
    expect(recipients.safeParse({ resourceId: 'resource', revision: 3, recipients: [{ account,
      readiness: { status: 'available', contentPublicKey: 'key', contentPublicKeyFingerprint: 'fingerprint' }, envelopeStatus: 'prepared' }] }).success).toBe(false);
  });
  it('declares canonical approval behavior for the complete action family', () => {
    const expectedApprovalByActionId = {
      'secrets.shared.list': { result: 'required' },
      'secrets.shared.hostedCredentials.list': { result: 'required' },
      'secrets.shared.create': { result: 'required', flow: 'deferred' },
      'secrets.shared.promote': { result: 'required', flow: 'deferred' },
      'secrets.shared.grants.set': { result: 'required', flow: 'deferred' },
      'secrets.shared.update': { result: 'required', flow: 'deferred' },
      'secrets.shared.delete': { result: 'required', flow: 'deferred' },
      'secrets.shared.reveal': { result: 'optional', flow: 'deferred' },
      'secrets.shared.repair': { result: 'required', flow: 'deferred' },
      'secrets.shared.disclosures.list': { result: 'required', flow: 'blocking' },
      'secrets.shared.recipients.list': { result: 'required', flow: 'blocking' },
    } as const;

    expect(Object.keys(expectedApprovalByActionId)).toEqual(SHARED_SAVED_SECRET_ACTION_IDS_V1);
    for (const actionId of SHARED_SAVED_SECRET_ACTION_IDS_V1) {
      expect(getActionSpec(actionId).approval, actionId).toEqual(expectedApprovalByActionId[actionId]);
    }
  });

  it('registers every user intent once through its real Home route', () => {
    expect(SHARED_SAVED_SECRET_ACTION_IDS_V1).toEqual([
      'secrets.shared.list',
      'secrets.shared.hostedCredentials.list',
      'secrets.shared.create',
      'secrets.shared.promote',
      'secrets.shared.grants.set',
      'secrets.shared.update',
      'secrets.shared.delete',
      'secrets.shared.reveal',
      'secrets.shared.repair',
      'secrets.shared.disclosures.list',
      'secrets.shared.recipients.list',
    ]);
    for (const id of SHARED_SAVED_SECRET_ACTION_IDS_V1) {
      expect(ActionIdSchema.parse(id)).toBe(id);
      expect(listActionSpecs().filter((spec) => spec.id === id)).toHaveLength(1);
      const spec = getActionSpec(id);
      if (!isSharedSavedSecretHomeActionIdV1(id)) {
        expect(spec.executionPlacement).toBe('client');
        expect(spec.serverTransport).toBeUndefined();
        continue;
      }
      expect(spec.inputSchema).toBe(SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1[id]);
      if (id === 'secrets.shared.grants.set') {
        const receipt = SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[id].parse({ resourceId: 'secret-1', revision: 3 });
        const pending = { ...receipt, preparation: { status: 'pending' } };
        const outputSchema = spec.outputSchema;
        if (!outputSchema) throw new Error('Missing Saved Secret grants Action output schema');
        expect(outputSchema.parse(receipt)).toEqual(receipt);
        expect(outputSchema.parse(pending)).toEqual(pending);
        expect(outputSchema.safeParse({ ...receipt, preparation: {} }).success).toBe(false);
      } else {
        expect(spec.outputSchema).toBe(SHARED_SAVED_SECRET_ACTION_OUTPUT_SCHEMAS_V1[id]);
      }
      expect(spec.executionPlacement).toBe('account');
      expect(spec.serverTransport?.path).toBe(SHARED_SAVED_SECRET_ACTION_PATHS_V1[id]);
      expect(spec.surfaces).toMatchObject({ ui: true, cli: true, agent: true, api: true, plugin: true });
      expect(spec.surfaces.mcp).toBe(true);
      expect(spec.bindings?.mcpToolName).toBe(id.replaceAll('.', '_'));
      expect(spec.approval).toEqual(id === 'secrets.shared.list' || id === 'secrets.shared.hostedCredentials.list'
        ? { result: 'required' }
        : { result: 'required', flow: 'deferred' });
    }
  });

  it('offers explicit recovery without accepting secret material or a new audience', () => {
    const spec = getActionSpec('secrets.shared.repair');
    const input = { resourceId: 'resource', expectedRevision: 3 };
    expect(spec.surfaces).toMatchObject({ ui: true, agent: true, mcp: true, cli: true });
    expect(spec.cli).toMatchObject({ acceptsServerId: true, commands: [{ path: ['secrets', 'shared', 'repair'], visibility: 'canonical' }] });
    expect(spec.inputSchema.parse(input)).toEqual(input);
    for (const surface of ['agent', 'mcp'] as const) {
      expect(resolveActionApprovalRouting({ actionId: spec.id, spec, input,
        context: { surface, authority: 'account_automation' }, settings: normalizeActionsSettingsV1({ v: 1 }) }).required).toBe(true);
    }
    expect(spec.inputSchema.safeParse({ resourceId: 'resource', expectedRevision: 3, accountGrants: ['new-person'] }).success).toBe(false);
    expect(spec.outputSchema.safeParse({ resourceId: 'resource', revision: 3, status: 'complete', value: 'secret' }).success).toBe(false);
  });

  it('binds raw V1 list and mutation requests from the source-owned row', () => {
    expect(bindHomeDomainActionHttpRequestV1('secrets.shared.list', {})).toEqual({
      method: 'GET',
      path: '/v1/account/saved-secrets/resources',
      body: undefined,
    });
    expect(bindHomeDomainActionHttpRequestV1('secrets.shared.grants.set', {
      resourceId: 'secret-1', expectedRevision: 2,
      accountGrants: [], teamGrants: ['team-1'], groupGrants: [],
    })).toEqual({
      method: 'POST',
      path: '/v1/account/saved-secrets/resources/grants',
      body: {
        resourceId: 'secret-1', expectedRevision: 2,
        accountGrants: [], teamGrants: ['team-1'], groupGrants: [],
      },
    });
  });

  it('carries structurally valid current recipient envelopes inside the atomic access intent', () => {
    const envelope = {
      recipientAccountId: 'account-2',
      encryptedDataKey: Buffer.alloc(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).toString('base64'),
      recipientContentPublicKeyFingerprint: 'content-key:v1:account-2',
    };
    expect(SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.shared.grants.set'].parse({
      resourceId: 'secret-1', expectedRevision: 2,
      accountGrants: ['account-2'], teamGrants: [], groupGrants: [],
      keyEnvelopes: [envelope],
    }).keyEnvelopes).toEqual([envelope]);
    expect(SHARED_SAVED_SECRET_ACTION_INPUT_SCHEMAS_V1['secrets.shared.grants.set'].safeParse({
      resourceId: 'secret-1', expectedRevision: 2,
      accountGrants: [], teamGrants: [], groupGrants: [],
      keyEnvelopes: [{
        ...envelope,
        encryptedDataKey: Buffer.alloc(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES - 1).toString('base64'),
      }],
    }).success).toBe(false);
  });

  it('projects secret-bearing mutation inputs to strict metadata-only observations', () => {
    const storedContent = {
      t: 'encrypted' as const,
      c: Buffer.alloc(40, 7).toString('base64'),
    };
    const keyEnvelope = {
      recipientAccountId: 'account-2',
      encryptedDataKey: Buffer.alloc(ENCRYPTED_DATA_KEY_ENVELOPE_V1_BYTES).toString('base64'),
      recipientContentPublicKeyFingerprint: 'content-key:v1:account-2',
    };
    const common = {
      resourceId: 'secret-1',
      displayName: 'CI token',
      kind: 'token' as const,
      encryptionMode: 'plain' as const,
      storedContent,
      accountGrants: ['account-2'],
      teamGrants: ['team-1'],
      groupGrants: ['group-1'],
      keyEnvelopes: [keyEnvelope],
    };

    expect(getActionSpec('secrets.shared.create').projectObservationInput?.(common)).toEqual({
      resourceId: 'secret-1',
      displayName: 'CI token',
      kind: 'token',
      encryptionMode: 'plain',
      accountGrants: ['account-2'],
      teamGrants: ['team-1'],
      groupGrants: ['group-1'],
    });
    expect(getActionSpec('secrets.shared.promote').projectObservationInput?.({
      ...common,
      expectedSettingsVersion: 7,
      nextSettings: { t: 'encrypted', c: 'sealed-settings-envelope' },
      referenceCensus: { accountMode: 'e2ee', profiles: { referenceGuardRevision: 0, rows: [] } },
      profileMutations: [],
    })).toEqual({
      resourceId: 'secret-1',
      displayName: 'CI token',
      kind: 'token',
      encryptionMode: 'plain',
      accountGrants: ['account-2'],
      teamGrants: ['team-1'],
      groupGrants: ['group-1'],
      expectedSettingsVersion: 7,
      alsoChanges: 'Account Settings',
    });
    expect(getActionSpec('secrets.shared.grants.set').projectObservationInput?.({
      resourceId: 'secret-1',
      expectedRevision: 2,
      accountGrants: ['account-2'],
      teamGrants: [],
      groupGrants: [],
      keyEnvelopes: [keyEnvelope],
    })).toEqual({
      resourceId: 'secret-1',
      expectedRevision: 2,
      accountGrants: ['account-2'],
      teamGrants: [],
      groupGrants: [],
    });
    expect(getActionSpec('secrets.shared.update').projectObservationInput?.({
      resourceId: 'secret-1',
      expectedRevision: 3,
      displayName: 'Rotated token',
      kind: 'token',
      storedContent,
    })).toEqual({
      resourceId: 'secret-1',
      expectedRevision: 3,
      displayName: 'Rotated token',
      kind: 'token',
    });
    // A mode conversion is the trust change an approver decides on (plan
    // 10.08 §10.5/§18.3(3)), so the observation names it; the payload and
    // the envelopes stay out.
    expect(getActionSpec('secrets.shared.update').projectObservationInput?.({
      resourceId: 'secret-1',
      expectedRevision: 3,
      displayName: 'Rotated token',
      kind: 'token',
      storedContent: { t: 'plain', v: { v: 1, name: 'Rotated token', kind: 'token', value: 'plain-value' } },
      toMode: 'plain',
    })).toEqual({
      resourceId: 'secret-1',
      expectedRevision: 3,
      displayName: 'Rotated token',
      kind: 'token',
      toMode: 'plain',
    });
    const encryptedConversion = getActionSpec('secrets.shared.update').projectObservationInput?.({
      resourceId: 'secret-1',
      expectedRevision: 3,
      displayName: 'Rotated token',
      kind: 'token',
      storedContent,
      toMode: 'e2ee',
      keyEnvelopes: [keyEnvelope],
    });
    expect(encryptedConversion).toEqual({
      resourceId: 'secret-1',
      expectedRevision: 3,
      displayName: 'Rotated token',
      kind: 'token',
      toMode: 'e2ee',
    });

    // Everybody who gets a secret, and every hosted use, is part of what the approver reads.
    const hostedWorkerConsents = [{ service: 'always_on', purpose: 'channel_status_notice' }];
    const consented = { ...common, keyEnvelopes: undefined, storedContent: { t: 'plain',
      v: { v: 1, name: 'CI token', kind: 'token', value: 'plain-value', hostedWorkerConsents } } };
    expect(getActionSpec('secrets.shared.create').projectObservationInput?.(consented)).toMatchObject({ hostedWorkerConsents });
    const batch = getActionSpec('secrets.shared.promote').projectObservationInput?.({
      ...common, expectedSettingsVersion: 7, nextSettings: null, profileMutations: [],
      referenceCensus: { accountMode: 'plain', profiles: { referenceGuardRevision: 0, rows: [] } },
      additionalSavedSecretResources: [{ ...consented, resourceId: 'secret-2', accountGrants: ['account-3'] }],
    });
    expect(batch).toMatchObject({ additionalSavedSecretResources: [
      { resourceId: 'secret-2', accountGrants: ['account-3'], hostedWorkerConsents },
    ] });
    expect(JSON.stringify(batch)).not.toContain('plain-value');
    expect(batch).not.toHaveProperty('alsoChanges');
    // Everything else a promotion writes is named, without its content.
    const wide = getActionSpec('secrets.shared.promote').projectObservationInput?.({
      ...common, expectedSettingsVersion: 7, nextSettings: { t: 'encrypted', c: 'sealed-settings-envelope' }, profileMutations: [],
      catalogMutations: { mcp: { expectedRevision: 2, content: { t: 'encrypted', c: 'sealed-mcp-catalog' } } },
      notificationChannelMutation: { expectedRevision: 3, content: { t: 'encrypted', c: 'sealed-channels' } },
      referenceCensus: { accountMode: 'e2ee', profiles: { referenceGuardRevision: 0, rows: [] },
        catalogs: { mcp: 2, acp: 'absent', providerConnections: 'absent', connectedConfigurations: 'absent',
          connectedPurposes: 'absent' }, notificationChannels: { revision: 3, resourceRefs: [] } },
    });
    expect(wide).toMatchObject({ alsoChanges: 'Account Settings, Notification channels, MCP servers' });
    expect(JSON.stringify(wide)).not.toContain('sealed-');

    for (const actionId of [
      'secrets.shared.create',
      'secrets.shared.promote',
      'secrets.shared.grants.set',
      'secrets.shared.update',
    ] as const) {
      const projected = getActionSpec(actionId).projectObservationInput?.({
        ...common,
        expectedSettingsVersion: 7,
        expectedRevision: 3,
        nextSettings: { t: 'encrypted', c: 'sealed-settings-envelope' },
      });
      expect(JSON.stringify(projected)).not.toContain(storedContent.c);
      expect(JSON.stringify(projected)).not.toContain('sealed-settings-envelope');
      expect(JSON.stringify(projected)).not.toContain(keyEnvelope.encryptedDataKey);
    }

    expect(getActionSpec('secrets.shared.promote').projectObservationInput?.({
      ...common,
      expectedSettingsVersion: 7,
      nextSettings: { t: 'encrypted' },
      referenceCensus: { accountMode: 'e2ee', profiles: { referenceGuardRevision: 0, rows: [] } },
      profileMutations: [],
    })).toEqual({});

    expect(getActionSpec('secrets.shared.create').projectObservationInput?.({
      ...common,
      unknownSecretField: 'must-not-pass-through',
    })).toEqual({});
  });
});
