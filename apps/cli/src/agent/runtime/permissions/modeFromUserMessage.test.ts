import { describe, expect, it } from 'vitest';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';

import { resolvePermissionModeForQueueingUserMessage } from './modeFromUserMessage';

describe('resolvePermissionModeForQueueingUserMessage', () => {
  it('refuses a staged turn override above the Machine ceiling without changing the Session baseline', () => {
    const organizationPolicy = parseOrganizationPolicyV1(JSON.stringify({
      schemaVersion: 3, organization: 'Example', limits: { permissionCeiling: 'default' },
    }));
    const input = { currentPermissionMode: 'default' as const, organizationPolicy };
    expect(resolvePermissionModeForQueueingUserMessage({ ...input, messagePermissionModeRaw: 'read_only' })).toEqual({
      ok: true, currentPermissionMode: 'default', queuePermissionMode: 'read-only', didChange: true,
    });
    expect(resolvePermissionModeForQueueingUserMessage({ ...input, messagePermissionModeRaw: 'yolo' })).toEqual({
      ok: false, reason: 'permission_exceeds_ceiling', field: 'limits.permissionCeiling',
    });
  });

  it('keeps current mode when message has no permission override', () => {
    const result = resolvePermissionModeForQueueingUserMessage({
      currentPermissionMode: 'safe-yolo',
      messagePermissionModeRaw: undefined,
    });

    expect(result).toEqual({
      ok: true,
      currentPermissionMode: 'safe-yolo',
      queuePermissionMode: 'safe-yolo',
      didChange: false,
    });
  });

  it('normalizes the turn override without changing the owner baseline', () => {
    const result = resolvePermissionModeForQueueingUserMessage({
      currentPermissionMode: 'default',
      messagePermissionModeRaw: 'acceptEdits',
    });

    expect(result).toEqual({
      ok: true,
      currentPermissionMode: 'default',
      queuePermissionMode: 'safe-yolo',
      didChange: true,
    });
  });

  it('falls back to default when there is no current mode and override is invalid', () => {
    const result = resolvePermissionModeForQueueingUserMessage({
      currentPermissionMode: undefined,
      messagePermissionModeRaw: 123,
    });

    expect(result).toEqual({
      ok: true,
      currentPermissionMode: undefined,
      queuePermissionMode: 'default',
      didChange: false,
    });
  });

  it('reports no change for an alias respelling of the current mode (ported S-6)', () => {
    const result = resolvePermissionModeForQueueingUserMessage({
      currentPermissionMode: 'acceptEdits',
      messagePermissionModeRaw: 'safe-yolo',
    });

    expect(result).toEqual({
      ok: true,
      currentPermissionMode: 'safe-yolo',
      queuePermissionMode: 'safe-yolo',
      didChange: false,
    });
  });
});
