import { expect, it } from 'vitest';
import { createActionExecutor } from './actionExecutor.js';
import { ORGANIZATION_POLICY_CHECK_ACTION_ID, ORGANIZATION_POLICY_SHOW_ACTION_ID } from './specs/organizationPolicyActionIdsV1.js';
import { parseOrganizationPolicyV1, resolveInstalledOrganizationPolicy } from '../organizationPolicy/organizationPolicyV1.js';

it('projects only the target Machine policy and redacts document values from read and validation results', async () => {
  const raw = JSON.stringify({ schemaVersion: 3, organization: 'Target Organization',
    home: { locked: true, url: 'https://target.example.test/private-path' },
    supportUrl: 'https://support.example.test/help?token=private-query',
    sessionDefaults: { locked: true, values: { permissionModeByAgentTargetKey: { 'agent:example/agent': 'read-only' } } },
    limits: { permissionCeiling: 'default' },
  });
  const organizationPolicy = resolveInstalledOrganizationPolicy({
    file: { status: 'present', raw: '{invalid file' }, macosManaged: { status: 'present', raw },
  });
  const executor = createActionExecutor({ organizationPolicy });
  const first = await executor.execute(ORGANIZATION_POLICY_SHOW_ACTION_ID, { machineId: 'target' }, { surface: 'cli' });
  const second = await executor.execute(ORGANIZATION_POLICY_SHOW_ACTION_ID, { machineId: 'target' }, { surface: 'agent' });
  expect(second).toEqual(first);
  expect(first).toMatchObject({ ok: true, result: { status: 'loaded',
    source: { kind: 'macos_managed', shadowedFile: true },
    policy: { organization: 'Target Organization', lockedFields: ['home', 'sessionDefaults'],
      home: { origin: 'https://target.example.test', locked: true }, limits: { permissionCeiling: 'default' },
    },
  } });
  expect(JSON.stringify(first)).not.toMatch(/private-path|private-query|example\/agent/u);

  const invalid = await executor.execute(ORGANIZATION_POLICY_CHECK_ACTION_ID, { draftJson: raw.replace('read-only', 'private-invalid-mode') }, { surface: 'cli' });
  const parseResult = parseOrganizationPolicyV1(raw.replace('read-only', 'private-invalid-mode'));
  expect(parseResult.status).toBe('invalid');
  expect(invalid).toMatchObject({ ok: true, result: {
    status: 'invalid', source: { kind: 'draft' },
    error: { path: 'sessionDefaults.values.permissionModeByAgentTargetKey' },
  } });
  expect(JSON.stringify(invalid)).not.toContain('private-invalid-mode');
});
