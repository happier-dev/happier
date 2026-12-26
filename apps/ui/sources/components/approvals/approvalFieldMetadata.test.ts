import { expect, it } from 'vitest';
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
