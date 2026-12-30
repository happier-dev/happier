import { expect, it } from 'vitest';
import { ACTION_ID_FAMILIES_V1 } from '@happier-dev/protocol/actions/actionIds';
import { preloadTranslations } from '@/text';
import { localizeBuiltinInputFieldTitle } from '@/text/builtinInputPrompts';

import { describeApprovalRequestFields } from './approvalFieldValues';

it('keeps merge routing metadata in technical details while naming the source branch', () => {
    const rows = describeApprovalRequestFields({
        actionId: 'scm.branch.merge',
        actionArgs: {
            cwd: '.', sourceRef: 'feature/auth',
            backendPreference: { kind: 'prefer', backendId: 'git' },
            outcomeVersion: 1,
        },
    }).rows;
    expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'sourceRef', value: 'feature/auth' }),
        expect.objectContaining({ path: 'backendPreference', technical: true }),
        expect.objectContaining({ path: 'outcomeVersion', technical: true }),
    ]));
    expect(rows.find(row => row.path === 'sourceRef')).not.toHaveProperty('technical', true);
});

it('uses the Git noun for both Commit label spellings in French', async () => {
    await preloadTranslations('fr');
    expect(localizeBuiltinInputFieldTitle('Commit', 'fr')).toBe('Commit');
    expect(localizeBuiltinInputFieldTitle('commit', 'fr')).toBe('Commit');
});

it('keeps pool revision metadata in technical details while naming the pool', () => {
    const { rows } = describeApprovalRequestFields({
        actionId: 'connectedServices.pools.delete',
        actionArgs: {
            group: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'work-group' },
            expectedIncarnation: 'group-1',
            expectedGeneration: 4,
        },
    });
    expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'group' }),
        expect.objectContaining({ path: 'expectedIncarnation', technical: true }),
        expect.objectContaining({ path: 'expectedGeneration', technical: true }),
    ]));
    expect(rows.find(row => row.path === 'group')).not.toHaveProperty('technical', true);
});

it('keeps the saved backup policy revision in technical details while naming the environment', () => {
    const { rows } = describeApprovalRequestFields({
        actionId: 'deployments.backups.run',
        actionArgs: {
            serverId: 'home', environmentId: 'environment', machineId: 'machine', installationId: 'installation',
            targetLinkId: 'target', deploymentId: 'deployment', expectedRevision: 1, configRevision: 1,
        },
    });
    expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'environmentId' }),
        expect.objectContaining({ path: 'configRevision', technical: true }),
    ]));
    expect(rows.find(row => row.path === 'environmentId')).not.toHaveProperty('technical', true);
});

it('keeps disk identity under technical details while naming the storage path', () => {
    const { rows } = describeApprovalRequestFields({
        actionId: 'machines.storage.trash.move',
        actionArgs: {
            machineId: 'dev-machine',
            items: [{
                ref: {
                    itemId: 'build-cache', path: '/work/app/.cache',
                    identity: { dev: '81', ino: '4957', kind: 'directory' },
                    collectedAt: 0, collectedBy: { kind: 'person', accountId: 'account' },
                },
                expect: 'observed-cache', claimedVerdict: 'safe',
            }],
        },
    });
    const items = rows.find(row => row.path === 'items');
    expect(items?.kind === 'value' ? items.entries : undefined).toEqual(expect.arrayContaining([
        expect.objectContaining({ value: '81', technical: true }),
        expect.objectContaining({ value: '4957', technical: true }),
        expect.objectContaining({ value: '/work/app/.cache' }),
    ]));
    expect(items?.kind === 'value' && items.entries?.find(entry => entry.value === '/work/app/.cache'))
        .not.toHaveProperty('technical', true);
});

it('keeps the task concurrency token in technical details while naming the task', () => {
    const { rows } = describeApprovalRequestFields({
        actionId: 'tasks.internal.edit',
        actionArgs: {
            ownerAccountId: 'account', taskId: 'release-checklist', expectedVersion: 3,
            fields: { title: 'Update the release checklist' },
        },
    });
    expect(rows).toEqual(expect.arrayContaining([
        expect.objectContaining({ path: 'taskId' }),
        expect.objectContaining({ path: 'expectedVersion', technical: true }),
    ]));
    expect(rows.find(row => row.path === 'taskId')).not.toHaveProperty('technical', true);
});


it.each(ACTION_ID_FAMILIES_V1.external_sessions.filter(actionId =>
    actionId.startsWith('sessions.external.operation.') && actionId !== 'sessions.external.operation.status.get',
))('keeps the operation revision in technical details for %s', actionId => {
    const { rows } = describeApprovalRequestFields({
        actionId,
        actionArgs: { sessionId: 'release-session', operationId: 'release-import', revision: 3 },
    });
    expect(rows.find(row => row.path === 'revision')).toMatchObject({ technical: true });
    expect(rows.find(row => row.path === 'operationId')).toMatchObject({ value: 'release-import' });
    expect(rows.find(row => row.path === 'operationId')).not.toHaveProperty('technical', true);
});

it('keeps the workflow revision in technical details while naming the observed failure', () => {
    const { rows } = describeApprovalRequestFields({
        actionId: 'workflow.run.read_state.set',
        actionArgs: { runId: 'release-run', revision: 3, failedAt: '2026-12-26T14:00:00Z' },
    });
    expect(rows.find(row => row.path === 'revision')).toMatchObject({ technical: true });
    expect(rows.find(row => row.path === 'failedAt')).toMatchObject({ value: '2026-12-26T14:00:00Z' });
    expect(rows.find(row => row.path === 'failedAt')).not.toHaveProperty('technical', true);
});
