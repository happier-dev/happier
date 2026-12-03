import { describe, expect, it } from 'vitest';

import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { normalizePermissionModeToIntent, readMachineAllowedPermissionIntents } from './modeCanonical';

describe('readMachineAllowedPermissionIntents', () => {
  it('projects the Machine ceiling without excluding admissible narrower modes', () => {
    const policy = parseOrganizationPolicyV1(JSON.stringify({
      schemaVersion: 3, organization: 'Example', limits: { permissionCeiling: 'default' },
    }));
    expect(readMachineAllowedPermissionIntents(policy)).toEqual(['default', 'read-only', 'plan']);
  });
});

describe('normalizePermissionModeToIntent', () => {
  it('maps acceptEdits to safe-yolo', () => {
    expect(normalizePermissionModeToIntent('acceptEdits')).toBe('safe-yolo');
  });

  it('maps bypassPermissions to yolo', () => {
    expect(normalizePermissionModeToIntent('bypassPermissions')).toBe('yolo');
  });

  it('maps ask to default', () => {
    expect(normalizePermissionModeToIntent('ask')).toBe('default');
  });

  it('returns null for non-strings', () => {
    expect(normalizePermissionModeToIntent(null)).toBe(null);
    expect(normalizePermissionModeToIntent(123)).toBe(null);
  });
});
