import { describe, expect, it } from 'vitest';
import { ActionIdSchema } from './actionIds.js';
import { getActionSpec } from './actionSpecs.js';
import {
  bindHomeDomainActionHttpRequestV1,
  HomeDomainActionIdV1Schema,
  readHomeDomainActionErrorV1,
} from './homeDomainActionFamily.js';
import {
  isApprovalRequiredByActionsSettings,
  resolveActionApprovalRouting,
} from './actionApprovalPolicy.js';
import { normalizeActionsSettingsV1 } from './actionSettings.js';
import {
  ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES_V1,
  ACCOUNT_AVATAR_MAX_SOURCE_BYTES_V1,
  decodeAccountAvatarSourceV1,
} from '../account/profile.js';
import { encodeBase64 } from '../crypto/base64.js';

const TINY_PNG_BASE64 = encodeBase64(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), 'base64');

describe('Account avatar Actions and media contract', () => {
  it('binds account.avatar.set and account.avatar.remove to closed self-only Home routes', () => {
    const setId = ActionIdSchema.parse('account.avatar.set');
    const removeId = ActionIdSchema.parse('account.avatar.remove');
    const setSpec = getActionSpec(setId);
    const removeSpec = getActionSpec(removeId);

    expect(setSpec.safety).toBe('danger');
    expect(setSpec.sideEffectClass).toBe('write');
    expect(setSpec.surfaces).toMatchObject({ ui: true, agent: true, cli: true, plugin: true, mcp: false });
    expect(setSpec.inputSchema.safeParse({
      image: { mimeType: 'image/png', dataBase64: TINY_PNG_BASE64 },
      accountId: 'other-account',
    }).success).toBe(false);
    expect(setSpec.inputSchema.safeParse({
      image: { mimeType: 'image/webp', dataBase64: TINY_PNG_BASE64 },
    }).success).toBe(true);
    expect(setSpec.inputSchema.safeParse({
      image: { mimeType: 'image/svg+xml', dataBase64: TINY_PNG_BASE64 },
    }).success).toBe(false);

    const setInput = { image: { mimeType: 'image/png' as const, dataBase64: TINY_PNG_BASE64 } };
    expect(bindHomeDomainActionHttpRequestV1(HomeDomainActionIdV1Schema.parse(setId), setInput))
      .toEqual({ method: 'POST', path: '/v1/account/avatar', body: setInput });

    // Redacts raw base64 bytes from approval/audit observations.
    expect(setSpec.projectObservationInput?.(setInput)).toEqual({
      image: { mimeType: 'image/png' },
    });

    expect(removeSpec.safety).toBe('danger');
    expect(removeSpec.sideEffectClass).toBe('write');
    expect(removeSpec.surfaces).toMatchObject({ ui: true, agent: true, cli: true, plugin: true, mcp: false });
    expect(removeSpec.inputSchema.safeParse({ accountId: 'other-account' }).success).toBe(false);
    expect(bindHomeDomainActionHttpRequestV1(HomeDomainActionIdV1Schema.parse(removeId), {}))
      .toEqual({ method: 'DELETE', path: '/v1/account/avatar', body: {} });
  });

  it('requires durable approval custody for Agents and admits direct UI confirmation', () => {
    for (const rawId of ['account.avatar.set', 'account.avatar.remove'] as const) {
      const actionId = ActionIdSchema.parse(rawId);
      const spec = getActionSpec(actionId);
      expect(resolveActionApprovalRouting({
        actionId,
        spec,
        context: {
          surface: 'agent',
          authority: 'account_automation',
          actionCaller: { kind: 'session', sessionId: 'requester', starterDepth: 0, turnDepth: 0 },
        },
      })).toMatchObject({ required: true, flow: 'deferred', result: 'required' });

      const settings = normalizeActionsSettingsV1({ v: 1, actions: {} });
      expect(isApprovalRequiredByActionsSettings(actionId, settings, {
        surface: 'ui',
        authority: 'present_user',
      })).toBe(false);
    }
  });

  it('decodes canonical PNG/JPEG/WebP avatar sources and rejects malformed or oversized payloads', () => {
    expect(ACCOUNT_AVATAR_ACCEPTED_MIME_TYPES_V1).toEqual(['image/png', 'image/jpeg', 'image/webp']);
    expect(decodeAccountAvatarSourceV1({ mimeType: 'image/webp', dataBase64: TINY_PNG_BASE64 }))
      .toEqual({ status: 'ok', mimeType: 'image/webp', bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]) });

    expect(decodeAccountAvatarSourceV1({ mimeType: 'image/png', dataBase64: 'not valid base64!' }))
      .toEqual({ status: 'invalid', reason: 'malformed' });

    const oversizedBytes = new Uint8Array(ACCOUNT_AVATAR_MAX_SOURCE_BYTES_V1 + 3);
    expect(decodeAccountAvatarSourceV1({ mimeType: 'image/jpeg', dataBase64: encodeBase64(oversizedBytes, 'base64') }))
      .toEqual({ status: 'invalid', reason: 'too_large' });
  });

  it('passes typed Account avatar refusals through the Home domain error reader unchanged', () => {
    for (const error of ['invalid-avatar', 'avatar-too-large', 'unsupported-avatar-format', 'avatar-storage-unavailable'] as const) {
      expect(readHomeDomainActionErrorV1({ error })).toEqual({
        code: error,
        details: { error },
      });
    }
  });
});
