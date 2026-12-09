import { describe, expect, it } from 'vitest';
import { DeploymentCreationDefaultsV1Schema } from '@happier-dev/deployments/contracts/v1';
import { resolveDeploymentCreationDefaultsV1 as resolve } from './resolveDeploymentCreationDefaultsV1.js';

const ownServer = { kind: 'ownServer', machines: ['runtime-one', 'runtime-two'] } as const;
const projectOwner = { kind: 'account', accountId: 'owner' } as const;

describe('deployment creation defaults', () => {
  it('snapshots telemetry capability defaults for creation without enabling omitted choices', () => {
    const project = DeploymentCreationDefaultsV1Schema.parse({ telemetry: { metrics: true, exceptions: false } });
    const result = resolve({ projectOwner, projectSourceId: 'source', target: ownServer,
      projectDefaults: { projectSourceId: 'source', deploymentDefaults: project } });
    expect(result.values).toMatchObject({ telemetry: { metrics: true, exceptions: false } });
    expect(result.sources).toMatchObject({ telemetry: 'project' });
    expect(resolve({ projectOwner, projectSourceId: 'source', target: ownServer,
      projectDefaults: { projectSourceId: 'source', deploymentDefaults: project },
      explicit: { telemetry: { metrics: false, appLlmCost: true } } })).toMatchObject({
      values: { telemetry: { metrics: false, appLlmCost: true } }, sources: { telemetry: 'explicit' },
    });
    expect(resolve({ projectOwner, target: ownServer }).values).not.toHaveProperty('telemetry');
    expect(resolve({ projectOwner, target: ownServer,
      account: { accountId: 'owner', defaults: { telemetry: { metrics: true } } } }).values).not.toHaveProperty('telemetry');
  });
  it('resolves project default telemetryMachineId with explicit precedence and skips account defaults', () => {
    const project = DeploymentCreationDefaultsV1Schema.parse({ telemetryMachineId: 'project-collector' });
    const result = resolve({ projectOwner, projectSourceId: 'source', target: ownServer,
      projectDefaults: { projectSourceId: 'source', deploymentDefaults: project } });
    expect(result.values).toMatchObject({ telemetryMachineId: 'project-collector' });
    expect(result.sources).toMatchObject({ telemetryMachineId: 'project' });
    expect(resolve({ projectOwner, projectSourceId: 'source', target: ownServer,
      projectDefaults: { projectSourceId: 'source', deploymentDefaults: project },
      explicit: { telemetryMachineId: 'explicit-collector' } })).toMatchObject({
      values: { telemetryMachineId: 'explicit-collector' }, sources: { telemetryMachineId: 'explicit' },
    });
    expect(resolve({ projectOwner, target: ownServer }).values).not.toHaveProperty('telemetryMachineId');
    expect(resolve({ projectOwner, target: ownServer,
      account: { accountId: 'owner', defaults: { telemetryMachineId: 'account-collector' } } }).values).not.toHaveProperty('telemetryMachineId');
  });
  it('snapshots saved alert destinations once with Project precedence and skips personal defaults for Teams', () => {
    const account = DeploymentCreationDefaultsV1Schema.parse({ alertChannels: [{ channelId: 'happier.channel.slack/alerts',
      destination: { connectionId: 'account-slack', endpoint: { kind: 'shared', audience: 'shared', id: 'slack:T1:channel:C1' } } }] });
    const project = DeploymentCreationDefaultsV1Schema.parse({ alertChannels: [] });
    const result = resolve({ projectOwner, projectSourceId: 'source', target: ownServer,
      account: { accountId: 'owner', defaults: account }, projectDefaults: { projectSourceId: 'source', deploymentDefaults: project } });
    expect(result.values).toMatchObject({ alertChannels: [] });
    expect(result.sources).toMatchObject({ alertChannels: 'project' });
    expect(resolve({ projectOwner: { kind: 'team', teamId: 'team' }, target: ownServer,
      account: { accountId: 'owner', defaults: account } }).values).not.toHaveProperty('alertChannels');
  });
  it('resolves preview and backup first-setup choices with the same precedence and frozen review values', () => {
    const preferences = DeploymentCreationDefaultsV1Schema.parse({
      previewMachineId: 'preview-host', previewDatabase: 'own',
      backupDestination: { pluginId: 'backup.storage', localId: 's3' },
      backupSchedule: { kind: 'cron', scheduleExpr: '0 3 * * *', everyMs: null, timezone: 'UTC' },
      backupRetention: { kind: 'keep', daily: 14, weekly: 8 },
    });
    const result = resolve({ projectSourceId: 'source', projectOwner, target: ownServer,
      account: { accountId: 'owner', defaults: preferences },
      projectDefaults: { projectSourceId: 'source', deploymentDefaults: { previewDatabase: 'branch' } },
      explicit: { backupSchedule: null },
    });
    expect(result.values).toMatchObject({ ...preferences, previewDatabase: 'branch', backupSchedule: null });
    expect(result.sources).toMatchObject({ previewMachineId: 'account', previewDatabase: 'project',
      backupDestination: 'account', backupSchedule: 'explicit', backupRetention: 'account' });
    if (preferences.backupRetention?.kind === 'keep') preferences.backupRetention.daily = 99;
    expect(result.values.backupRetention).toEqual({ kind: 'keep', daily: 14, weekly: 8 });
    expect(resolve({ projectOwner: { kind: 'team', teamId: 'team' }, target: ownServer,
      account: { accountId: 'owner', defaults: preferences } }).values).not.toHaveProperty('previewMachineId');
  });

  it('resolves strict partial layers per field, preserving an explicit zero and review source', () => {
    const result = resolve({ projectSourceId: 'source', projectOwner, target: ownServer,
      explicit: DeploymentCreationDefaultsV1Schema.parse({ retainPreviousDeployments: 0 }),
      projectDefaults: { projectSourceId: 'source', deploymentDefaults: DeploymentCreationDefaultsV1Schema.parse({ buildMachineId: 'project-builder' }) },
      account: { accountId: 'owner', defaults: DeploymentCreationDefaultsV1Schema.parse({
        buildMachineId: 'account-builder', controllerMachineId: 'account-controller', retainPreviousDeployments: 9,
      }) },
    });
    expect(result).toEqual({
      values: { retainPreviousDeployments: 0, buildMachineId: 'project-builder', controllerMachineId: 'account-controller' },
      sources: { retainPreviousDeployments: 'explicit', buildMachineId: 'project', controllerMachineId: 'account' },
    });
    expect(DeploymentCreationDefaultsV1Schema.parse({})).toEqual({});
    expect(DeploymentCreationDefaultsV1Schema.parse(result.values)).toEqual(result.values);
  });

  it('skips every invoking member Account value for Team Projects and foreign Accounts', () => {
    const account = { accountId: 'owner', defaults: { buildMachineId: 'personal-builder', controllerMachineId: 'personal-controller', retainPreviousDeployments: 9 } };
    for (const owner of [{ kind: 'team', teamId: 'team' }, { kind: 'account', accountId: 'other' }] as const) {
      expect(resolve({ projectSourceId: 'source', projectOwner: owner, target: ownServer, account,
        projectDefaults: { projectSourceId: 'source', deploymentDefaults: { controllerMachineId: 'shared-controller' } } })).toEqual({
        values: { buildMachineId: 'runtime-one', controllerMachineId: 'shared-controller', retainPreviousDeployments: 1 },
        sources: { buildMachineId: 'builtin', controllerMachineId: 'project', retainPreviousDeployments: 'builtin' },
      });
    }
  });

  it('keeps platform placement honest when the invocation has no creating Machine', () => {
    expect(resolve({ projectOwner, target: { kind: 'platform' } })).toEqual({
      values: { retainPreviousDeployments: 1 }, sources: { retainPreviousDeployments: 'builtin' },
    });
    expect(resolve({ projectOwner, target: { kind: 'platform', creatingMachineId: 'creating-machine' } })).toEqual({
      values: { retainPreviousDeployments: 1, controllerMachineId: 'creating-machine' },
      sources: { retainPreviousDeployments: 'builtin', controllerMachineId: 'builtin' },
    });
    expect(resolve({ projectOwner, target: { kind: 'platform' }, account: { accountId: 'owner',
      defaults: { buildMachineId: 'own-server-builder', controllerMachineId: 'chosen-controller' } },
    })).toEqual({
      values: { retainPreviousDeployments: 1, controllerMachineId: 'chosen-controller' },
      sources: { retainPreviousDeployments: 'builtin', controllerMachineId: 'account' },
    });
  });

  it('keeps a configured own-server Environment without runtime placement distinct from a platform target', () => {
    const target = { kind: 'ownServer', machines: [] } as const;
    expect(resolve({ projectOwner, target })).toEqual({
      values: { retainPreviousDeployments: 1 }, sources: { retainPreviousDeployments: 'builtin' },
    });
    expect(resolve({ projectSourceId: 'source', projectOwner, target,
      projectDefaults: { projectSourceId: 'source', deploymentDefaults: { buildMachineId: 'future-builder' } },
      explicit: { controllerMachineId: 'configured-controller' } })).toEqual({
      values: { buildMachineId: 'future-builder', controllerMachineId: 'configured-controller', retainPreviousDeployments: 1 },
      sources: { buildMachineId: 'project', controllerMachineId: 'explicit', retainPreviousDeployments: 'builtin' },
    });
  });

  it('captures resolved review values without mutating or retaining live default pointers', () => {
    const projectDefaults = { controllerMachineId: 'reviewed-controller' };
    const explicit = { buildMachineId: 'chosen-builder' };
    const result = resolve({ projectSourceId: 'source', projectOwner, target: ownServer,
      projectDefaults: { projectSourceId: 'source', deploymentDefaults: projectDefaults }, explicit });
    expect(projectDefaults).toEqual({ controllerMachineId: 'reviewed-controller' });
    expect(explicit).toEqual({ buildMachineId: 'chosen-builder' });
    projectDefaults.controllerMachineId = 'later-controller';
    explicit.buildMachineId = 'later-builder';
    expect(result.values).toEqual({ buildMachineId: 'chosen-builder', controllerMachineId: 'reviewed-controller', retainPreviousDeployments: 1 });
  });

  it('refuses a shared leaf belonging to another Project instead of applying its values', () => {
    expect(() => resolve({ projectSourceId: 'source', projectOwner, target: ownServer,
      projectDefaults: { projectSourceId: 'foreign', deploymentDefaults: { buildMachineId: 'foreign-builder' } },
    })).toThrow(expect.objectContaining({ code: 'project_defaults_scope_mismatch' }));
  });
});
