import { describe, expect, it } from 'vitest';

import {
  DATABASE_ACTION_IDS_V1, DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1, DATABASE_DESCRIBE_ACTION_ID_V1,
  DATABASE_TARGETS_CONNECT_ACTION_ID_V1, TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1,
} from './actionIdsDatabaseV1.js';
import { databaseActionMetadata, readDatabaseActionMachineAdmissionV1 } from './databaseActionMetadata.js';
import {
  pluginActionConfirmationDependsOnInput, pluginActionDeclarationRequiresConfirmationForInput,
  pluginActionRequiresPresentUserIntent,
} from '../plugins/actions/invocation.js';

it('reviews the connection name without exposing its Saved Secret reference', () => {
  expect(databaseActionMetadata[DATABASE_TARGETS_CONNECT_ACTION_ID_V1].confirmation?.inputFields)
    .toEqual([{ path: 'label', title: 'Connection name' }]);
});

describe('database capture confirmations', () => {
  it('asks once before capture turns on (or retries), never when it turns off', () => {
    const configure = databaseActionMetadata[DATABASE_CAPTURE_CONFIGURE_ACTION_ID_V1];
    const project = { machineId: 'machine', projectId: 'project' };
    const asks = (input: unknown) => pluginActionDeclarationRequiresConfirmationForInput(configure, 'ui', input);
    expect(asks({ project, enabled: true })).toBe(true);
    expect(asks({ project, enabled: true, retry: true })).toBe(true);
    expect(asks({ project, enabled: false })).toBe(false);
  });

  it('lets mounted requests and CLI refresh one issue while bulk refresh and saved Ask still confirm', () => {
    const refresh = databaseActionMetadata[TELEMETRY_EXCEPTION_ISSUES_REFRESH_ACTION_ID_V1];
    const environment = { serverId: 'home', environmentId: 'env' };
    const issue = { ...environment, issueId: 'opened-issue' };
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', issue, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', environment, 'present_user')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', { ...issue, issueId: '' }, 'present_user')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', issue, 'account_automation')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', environment, 'account_automation')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'ui', { ...issue, issueId: '' }, 'account_automation')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'cli', issue, 'present_user')).toBe(false);
    expect(pluginActionRequiresPresentUserIntent(refresh, 'cli', environment, 'present_user')).toBe(true);
    expect(pluginActionRequiresPresentUserIntent(
      { ...refresh, approvalRequiredByActionSettings: true }, 'ui', issue, 'account_automation',
    )).toBe(true);
    expect(pluginActionConfirmationDependsOnInput(refresh, 'ui', 'account_automation')).toBe(true);
  });
});

it('resolves Action admission without scanning the Database Action catalog', () => {
  const ownEntries = Object.getOwnPropertyDescriptors(DATABASE_ACTION_IDS_V1);
  let entriesRead = 0;
  try {
    for (const [key, descriptor] of Object.entries(ownEntries)) {
      if (key === 'length') continue;
      Object.defineProperty(DATABASE_ACTION_IDS_V1, key, {
        configurable: true, get() { entriesRead++; return descriptor.value; },
      });
    }
    expect(readDatabaseActionMachineAdmissionV1('unregistered.action')).toBeUndefined();
    expect(readDatabaseActionMachineAdmissionV1(DATABASE_DESCRIBE_ACTION_ID_V1)).toBe('use');
    expect(entriesRead).toBe(0);
  } finally {
    Object.defineProperties(DATABASE_ACTION_IDS_V1, ownEntries);
  }
});
