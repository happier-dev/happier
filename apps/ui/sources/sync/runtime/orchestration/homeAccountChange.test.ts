import { describe, expect, it, vi } from 'vitest';
import { deriveArtifactStoredKindV1, PROMPT_DOC_ARTIFACT_KIND_V2 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { BOT_TEMPLATE_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import * as changePlanner from './changesPlanner';
import { log } from '@/log';
import { ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1, buildAutomationRunSummaryChangeEntityIdV1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';
import { UpdateContainerSchema } from '@happier-dev/protocol/updates';
import { NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1 } from '@happier-dev/protocol/account/settings/notificationChannelRecordV1';
import { buildSessionDraftAccountChangeEntityIdV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { buildProjectAccountRowPhysicalKeyV1 } from '@happier-dev/protocol/projects/projectAccountRowsV1';
import {
    getHomeAccountChangeDemandedServerIds,
    isHomeAdministrationAccountChange,
    isTeamHomeAccountChange,
    publishHomeAccountChange,
    publishHomeAccountChangeForRouting,
    publishHomeAccountChangeWake,
    retainsHomeAccountCredential,
    subscribeHomeAccountChange,
} from './homeAccountChange';

describe('Home Account change subscriptions', () => {
    it('retains the same sign-in when its refresh credential rotates, but refuses another sign-in', () => {
        const token = (sid: string, signature: string) => `e30.${Buffer.from(JSON.stringify({
            sub: 'account-a', sid, tokenEpoch: 0,
            provenance: { v: 1, kind: 'account', authority: 'present_user' },
        })).toString('base64url')}.${signature}`;
        const previous = { token: token('sign-in-a', 'first'), refreshCredential: 'old-refresh' };
        expect(retainsHomeAccountCredential(previous,
            { token: token('sign-in-a', 'second'), refreshCredential: 'new-refresh' })).toBe(true);
        expect(retainsHomeAccountCredential(previous,
            { token: token('sign-in-b', 'second'), refreshCredential: 'new-refresh' })).toBe(false);
        expect(retainsHomeAccountCredential({ token: token('sign-in-a', 'first') },
            { token: token('sign-in-a', 'second'), refreshCredential: 'new-refresh' })).toBe(true);
        expect(retainsHomeAccountCredential(previous,
            { token: token('sign-in-a', 'second') })).toBe(false);
    });
    it('scopes early and consumed Artifact changes while retaining coarse recovery and legacy wakes', () => {
        const observer = vi.fn();
        const template = deriveArtifactStoredKindV1({ kind: BOT_TEMPLATE_ARTIFACT_KIND_V1 });
        const document = deriveArtifactStoredKindV1({ kind: PROMPT_DOC_ARTIFACT_KIND_V2 });
        const dispose = subscribeHomeAccountChange(observer, { artifactKinds: [BOT_TEMPLATE_ARTIFACT_KIND_V1],
            includeCatchUpPending: true, reconnect: 'refresh' });
        try {
            for (const source of ['socket', 'catch-up-pending'] as const) {
                publishHomeAccountChangeWake('artifact-home', { t: 'account-change', changeKinds: ['artifact'],
                    entityIds: ['unknown-document'], artifactKinds: [document] }, source);
            }
            const documentPlan = changePlanner.planSyncActionsFromChanges([
                { kind: 'artifact', entityId: 'unknown-document', cursor: 1, changedAt: 0, hint: { artifactKinds: [document] } },
                { kind: 'session', entityId: 'session', cursor: 2, changedAt: 0 },
            ]);
            publishHomeAccountChange('artifact-home', ['unknown-document', 'session'], { changeKinds: ['artifact', 'session'],
                artifactKinds: changePlanner.plannedArtifactKinds(documentPlan), feedPageConsumed: true });
            expect(observer).not.toHaveBeenCalled();
            publishHomeAccountChangeWake('artifact-home', { t: 'account-change', changeKinds: ['artifact'],
                entityIds: ['new-share'], artifactKinds: [template] }, 'socket');
            expect(observer).toHaveBeenCalledTimes(1);
            // Mixed known kinds must wake both the old and new kind after a type transition.
            publishHomeAccountChange('artifact-home', ['transition'], { changeKinds: ['artifact'],
                artifactKinds: [document, template], feedPageConsumed: true });
            expect(observer).toHaveBeenCalledTimes(2);
            const partialPlan = changePlanner.planSyncActionsFromChanges([
                { kind: 'artifact', entityId: 'document', cursor: 3, changedAt: 0, hint: { artifactKinds: [document] } },
                { kind: 'artifact', entityId: 'legacy', cursor: 4, changedAt: 0 },
            ]);
            publishHomeAccountChange('artifact-home', ['document', 'legacy'], { changeKinds: ['artifact'],
                artifactKinds: changePlanner.plannedArtifactKinds(partialPlan), feedPageConsumed: true });
            expect(observer).toHaveBeenCalledTimes(3);
            for (const artifactKinds of [undefined, [], ['invalid']]) {
                publishHomeAccountChangeWake('artifact-home', { t: 'account-change', changeKinds: ['artifact'],
                    entityIds: ['legacy'], artifactKinds }, 'socket');
            }
            publishHomeAccountChange('artifact-home', undefined, { source: 'snapshot' });
            publishHomeAccountChange('artifact-home', undefined, { source: 'connected', changesCatchUp: true });
            expect(observer).toHaveBeenCalledTimes(8);
        } finally { dispose(); }
    });
    it('delivers an addressed Project row on a secondary Home only to subscribing consumers', () => {
        const projectId = buildProjectAccountRowPhysicalKeyV1({ kind: 'relationship-graph' });
        const catalog = vi.fn();
        const project = vi.fn();
        const releaseCatalog = subscribeHomeAccountChange(catalog, { serverIds: ['secondary-home'] });
        const releaseProject = subscribeHomeAccountChange(project, { serverIds: ['secondary-home'], projectAccountRows: true });
        try {
            const wake = { t: 'account-change' as const, changeKinds: ['account' as const], entityIds: [projectId] };
            const event = publishHomeAccountChangeWake('secondary-home', wake, 'socket');
            expect(event).toMatchObject({ sessionListQueryAffects: false, accountSettingsAffects: false });
            expect(catalog).toHaveBeenCalledTimes(0);
            expect(project).toHaveBeenCalledTimes(1);
            expect(project).toHaveBeenCalledWith(expect.objectContaining({ entityIds: [projectId] }));

            // The Project key does not hide independently committed changes.
            publishHomeAccountChangeWake('secondary-home', { ...wake, entityIds: [projectId, 'self'] }, 'socket');
            publishHomeAccountChange('secondary-home', undefined, { source: 'snapshot' });
            expect(catalog).toHaveBeenCalledTimes(2);
            expect(project).toHaveBeenCalledTimes(3);
        } finally { releaseProject(); releaseCatalog(); }
    });

    it('retains addressed Team and saved-check routing on a secondary Home and recovers on an unaddressed wake', () => {
        const teamWake = { t: 'account-change' as const, changeKinds: ['account' as const],
            entityIds: [TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1] };
        const teamRouting = UpdateContainerSchema.parse({ id: 'team-wake', seq: 1, createdAt: 1,
            body: teamWake, teamIds: ['team-a'] });
        const teamEvent = publishHomeAccountChangeWake('secondary-home', teamWake, 'socket', undefined, teamRouting);
        expect(isTeamHomeAccountChange(teamEvent, 'team-a')).toBe(true);
        expect(isTeamHomeAccountChange(teamEvent, 'team-b')).toBe(false);
        const unknownTeam = publishHomeAccountChangeWake('secondary-home', teamWake, 'socket');
        expect(isTeamHomeAccountChange(unknownTeam, 'team-b')).toBe(true);

        const automationWake = { t: 'account-change' as const, changeKinds: ['automation' as const], entityIds: ['automation-a'] };
        const automationRouting = UpdateContainerSchema.parse({ id: 'automation-wake', seq: 2, createdAt: 1,
            body: automationWake, deploymentSavedCheckEnvironmentIds: [] });
        expect(publishHomeAccountChangeWake('secondary-home', automationWake, 'socket', undefined, automationRouting))
            .toMatchObject({ workflowTriggersAffect: true, deploymentSavedCheckEnvironmentIds: [] });
        const gap = publishHomeAccountChangeForRouting('secondary-home', undefined, { source: 'connected' });
        expect(isTeamHomeAccountChange(gap, 'team-b')).toBe(true);
        expect(gap.deploymentSavedCheckEnvironmentIds).toBeUndefined();
    });

    it('routes a primary reconnect wake by each observer\'s reconnect class, and a secondary Home reconnect to all', () => {
        // A current app: one covered reader, one reader of data outside the changes feed, one reader whose
        // last read is current. A primary reconnect's changes catch-up delivers what changed while away.
        const reads = { covered: 0, refresh: 0, recover: 0 };
        let recoverReadCurrent = true;
        const releases = [
            subscribeHomeAccountChange(() => { reads.covered += 1; }),
            subscribeHomeAccountChange(() => { reads.refresh += 1; }, { reconnect: 'refresh' }),
            subscribeHomeAccountChange(() => { reads.recover += 1; }, { reconnect: { readNotCurrent: () => !recoverReadCurrent } }),
        ];
        try {
            publishHomeAccountChange('primary-home', undefined, { source: 'connected', changesCatchUp: true });
            expect(reads).toEqual({ covered: 0, refresh: 1, recover: 0 });
            // A reader whose last read failed during the outage still recovers on the reconnect.
            recoverReadCurrent = false;
            publishHomeAccountChange('primary-home', undefined, { source: 'connected', changesCatchUp: true });
            expect(reads).toEqual({ covered: 0, refresh: 2, recover: 1 });
            // A first connect has no away period: only the reader whose read failed re-reads.
            publishHomeAccountChange('primary-home', undefined, { source: 'connected', changesCatchUp: true, firstConnect: true });
            expect(reads).toEqual({ covered: 0, refresh: 2, recover: 2 });
            // The catch-up's own page still wakes covered readers.
            publishHomeAccountChange('primary-home', ['self'], { changeKinds: ['account'], feedPageConsumed: true });
            expect(reads.covered).toBe(1);
            // A secondary Home has no changes catch-up: every reader re-reads.
            recoverReadCurrent = true;
            publishHomeAccountChange('secondary-home', undefined, { source: 'connected' });
            expect(reads).toEqual({ covered: 2, refresh: 4, recover: 4 });
        } finally { for (const release of releases) release(); }
    });
    it('reports an observer failure without suppressing its siblings', () => {
        const logged = vi.spyOn(log, 'log');
        const sibling = vi.fn();
        const unsubscribeFailing = subscribeHomeAccountChange(() => { throw new Error('observer failed'); }, { serverIds: ['observer-home'] });
        const unsubscribeSibling = subscribeHomeAccountChange(sibling, { serverIds: ['observer-home'] });
        try {
            publishHomeAccountChange('observer-home', ['session-a'], { source: 'socket', changeKinds: ['session'], sessionSystemRecords: [] });
            expect({ siblingCalls: sibling.mock.calls.length,
                failures: logged.mock.calls.filter(([line]) => line.includes('observer failed')).length })
                .toEqual({ siblingCalls: 1, failures: 1 });
        } finally { unsubscribeFailing(); unsubscribeSibling(); logged.mockRestore(); }
    });

    it('does not deliver coarse socket catch-up-pending wakes to recovery-only observers while keeping blocked-cursor recovery (W8-FIN-02)', () => {
        const recoveryObserver = vi.fn();
        const eagerObserver = vi.fn();
        const releaseRecovery = subscribeHomeAccountChange(recoveryObserver, { includeCatchUpPending: 'recovery' });
        const releaseEager = subscribeHomeAccountChange(eagerObserver, { includeCatchUpPending: true });
        try {
            // Ordinary socket account-change wake whose coarse account kind strips event.entityIds to undefined.
            publishHomeAccountChangeWake('primary-home', {
                t: 'account-change',
                changeKinds: ['account'],
                entityIds: ['self'],
            }, 'catch-up-pending');
            expect(recoveryObserver).not.toHaveBeenCalled();
            expect(eagerObserver).toHaveBeenCalledTimes(1);

            // Actual unscoped blocked-cursor recovery (no entityIds and no changeKinds) must still reach recovery observers.
            publishHomeAccountChange('primary-home', undefined, { source: 'catch-up-pending' });
            expect(recoveryObserver).toHaveBeenCalledTimes(1);
            expect(eagerObserver).toHaveBeenCalledTimes(2);
        } finally {
            releaseRecovery();
            releaseEager();
        }
    });
    it('routes Session-only wakes without waking unrelated Home catalogs', () => {
        const event = publishHomeAccountChangeForRouting('session-home', ['session-a'], {
            source: 'socket', changeKinds: ['session'], sessionSystemRecords: [] });
        expect(event).toMatchObject({ accountSettingsAffects: false, profileCatalogAffects: false,
            workflowTriggersAffect: false, workflowDefinitionsAffect: false });
        // Kind-only routing cannot exclude Session accounting without a detailed hint.
        expect(event.usageQueryAffects).toBe(true);
        expect(publishHomeAccountChangeForRouting('session-home', undefined, { source: 'socket' }))
            .toMatchObject({ accountSettingsAffects: true, workflowTriggersAffect: true });
        expect(publishHomeAccountChangeForRouting('session-home', ['unknown-plugin'], {
            source: 'socket', changeKinds: ['pluginDomain'] }).workflowTriggersAffect).toBe(true);
    });
    it.each(['socket', 'catch-up-pending'] as const)('routes a draft row wake on %s without a coarse Settings/Profile refresh', source => {
        // Every composer keystroke writes a draft row; its content-free wake names only the row id.
        const draft = buildSessionDraftAccountChangeEntityIdV2({ kind: 'newSession', draftId: '5d1f5c3e-2b7a-4c55-9a39-1a6f0f6f2d11' });
        const event = publishHomeAccountChangeWake('draft-home', { t: 'account-change', changeKinds: ['account'], entityIds: [draft] }, source);
        expect(event).toMatchObject({ changeKinds: ['account'], entityIds: [draft], accountSettingsAffects: false,
            publicProfileAffects: false, profileCatalogAffects: false });
        // An unknown Account row keeps the conservative coarse recovery.
        expect(publishHomeAccountChangeWake('draft-home', { t: 'account-change', changeKinds: ['account'], entityIds: ['unknown-row'] }, source))
            .toMatchObject({ accountSettingsAffects: true });
    });
    it('keeps a single Session folder move scoped on the wake and the feed', () => {
        const change = {
            kind: 'account' as const,
            entityId: 'session-folder-assignments:moved-session',
            cursor: 9,
            changedAt: 0,
            hint: { sessionOrganization: true, scope: 'folderAssignments', sessionIds: ['moved-session'], folderIds: ['occupied-folder'] },
        };
        for (const source of ['socket', 'catch-up-pending'] as const) {
            const event = publishHomeAccountChangeWake('folder-home', {
                t: 'account-change', changeKinds: ['account'], entityIds: [change.entityId],
            }, source);
            expect(event).toMatchObject({ accountSettingsAffects: false, publicProfileAffects: false,
                profileCatalogAffects: false, machineResourcesAffect: false, sessionFolderChanges: ['moved-session'] });
        }

        // The destination may contain other Sessions. Only the moved Session needs its assignment read.
        const planned = changePlanner.planSyncActionsFromChanges([change]);
        expect(planned.invalidate.sessionFolderAssignments).toBe(true);
        expect(planned.sessionFolderAssignmentSessionIds).toEqual(['moved-session']);
        expect(planned.sessionOrganization.mode).toBe('none');
        expect(changePlanner.classifyChangeForCheckpoint(change, {
            isSessionMessagesLoaded: () => false,
        }).materializationProof).toBe('session-folder-assignment-refresh');
    });
    it('retains exact saved Workflow candidates with the definition owner identity vocabulary', () => {
        const observer = vi.fn();
        const dispose = subscribeHomeAccountChange(observer);
        try {
            const ids = ['11111111-1111-4111-8111-111111111111', 'retained-saved-definition'];
            publishHomeAccountChange('workflow-home', ids, { changeKinds: ['artifact'], feedPageConsumed: true });
            expect(observer).toHaveBeenLastCalledWith(expect.objectContaining({ changedWorkflowDefinitionIds: ids }));
        } finally { dispose(); }
    });
    it('retains the exact accounting relevance fact independently of private evidence', () => {
        const observer = vi.fn();
        const dispose = subscribeHomeAccountChange(observer);
        try {
            publishHomeAccountChange('accounting-home', ['session-a'], { changeKinds: ['session'],
                usageQueryAffects: true, usageAccountingAffects: false });
            expect(observer).toHaveBeenLastCalledWith(expect.objectContaining({
                usageQueryAffects: true, usageAccountingAffects: false,
            }));
            publishHomeAccountChange('accounting-home', ['session-a'], { changeKinds: ['session'] });
            expect(observer.mock.calls.at(-1)?.[0]).not.toHaveProperty('usageAccountingAffects');
        } finally { dispose(); }
    });
    it('publishes the planned accounting relevance of secondary private and notification catalog wakes', () => {
        for (const kind of ['discussion', 'share', 'machineRecipientAccess'] as const) {
            const event = publishHomeAccountChangeWake('accounting-home', {
                t: 'account-change', changeKinds: [kind], entityIds: ['private-fact'],
            }, 'socket');
            expect.soft(event.usageAccountingAffects, kind).toBe(false);
        }
        const notification = publishHomeAccountChangeWake('accounting-home', {
            t: 'account-change', changeKinds: ['account'], entityIds: [NOTIFICATION_CHANNELS_ACCOUNT_KV_KEY_V1],
        }, 'socket');
        expect.soft(notification.usageQueryAffects, 'Notification channel configuration changes no Usage inputs').toBe(false);
        expect.soft(notification.usageAccountingAffects).toBe(false);
        const unknown = publishHomeAccountChangeWake('accounting-home', {
            t: 'account-change', changeKinds: ['account'], entityIds: ['unknown-account-fact'],
        }, 'socket');
        expect(unknown.usageQueryAffects).not.toBe(false);
        expect(unknown.usageAccountingAffects).not.toBe(false);
    });
    it('wakes an exact Usage source subscriber only for its Home/Machine and recovery while preserving generic observers', () => {
        const sourceObserver = vi.fn();
        const genericObserver = vi.fn();
        const beforeDemand = getHomeAccountChangeDemandedServerIds();
        const releaseSource = subscribeHomeAccountChange(sourceObserver, {
            serverIds: ['source-topic-home'], usageSourcesMachineIds: ['source-machine'],
        });
        const scopedObserver = vi.fn();
        const releaseScoped = subscribeHomeAccountChange(scopedObserver, { serverIds: ['source-topic-home'] });
        const releaseGeneric = subscribeHomeAccountChange(genericObserver);
        try {
            expect(getHomeAccountChangeDemandedServerIds()).toContain('source-topic-home');
            for (let index = 0; index < 20; index++) {
                publishHomeAccountChange('source-topic-home', [`session-${index}`], { changeKinds: ['session'] });
            }
            publishHomeAccountChange('source-topic-home', [], { usageSourcesMachineIds: ['another-machine'] });
            publishHomeAccountChange('another-home', [], { usageSourcesMachineIds: ['source-machine'] });
            publishHomeAccountChange('another-home', undefined, { source: 'connected' });
            expect.soft(sourceObserver, 'Unrelated Home facts must not wake the Source consumer').not.toHaveBeenCalled();
            // DFIX-C D6: explicit Home demand also scopes delivery; unscoped
            // observers retain their cross-Home observation contract.
            expect(scopedObserver).toHaveBeenCalledTimes(21);
            expect(scopedObserver.mock.calls.every(([event]) => event.serverId === 'source-topic-home')).toBe(true);
            expect(genericObserver).toHaveBeenCalledWith(expect.objectContaining({ serverId: 'source-topic-home', changeKinds: ['session'] }));
            expect(genericObserver).toHaveBeenCalledWith(expect.objectContaining({ serverId: 'another-home', source: 'connected' }));

            publishHomeAccountChange('source-topic-home', [], { usageSourcesMachineIds: ['source-machine'] });
            expect(sourceObserver).toHaveBeenCalledTimes(1);
            expect(sourceObserver).toHaveBeenLastCalledWith(expect.objectContaining({
                serverId: 'source-topic-home', usageSourcesMachineIds: ['source-machine'],
            }));
            for (const source of ['connected', 'snapshot'] as const) {
                publishHomeAccountChange('source-topic-home', undefined, { source });
                expect(sourceObserver).toHaveBeenLastCalledWith(expect.objectContaining({ serverId: 'source-topic-home', source }));
            }
            expect(sourceObserver).toHaveBeenCalledTimes(3);
            releaseSource();
            publishHomeAccountChange('source-topic-home', [], { usageSourcesMachineIds: ['source-machine'] });
            expect(sourceObserver).toHaveBeenCalledTimes(3);
        } finally { releaseSource(); releaseScoped(); releaseGeneric(); }
        expect(getHomeAccountChangeDemandedServerIds()).toEqual(beforeDemand);
    });

    it('treats a linked-identity change as Home administration eligibility input', () => {
        const event = (entityIds: string[]) => ({ serverId: 'home-a', entityIds }) as Parameters<typeof isHomeAdministrationAccountChange>[0];
        expect(isHomeAdministrationAccountChange(event([ACCOUNT_IDENTITIES_ACCOUNT_CHANGE_ENTITY_ID_V1]))).toBe(true);
        expect(isHomeAdministrationAccountChange(event(['unrelated-row']))).toBe(false);
    });
});

it.each(['socket', 'catch-up-pending'] as const)('keeps compact record accounting quiet on %s while mixed accounting still wakes', async source => {
    const { buildSessionSystemRecordChangeV1 } = await import('@happier-dev/protocol/sessions/board/changeHint');
    const { USAGE_SESSION_WORK_FACTS_SYSTEM_RECORD_ADDRESS } = await import('@happier-dev/protocol/usage/usageWorkEvidence');
    const change = buildSessionSystemRecordChangeV1('compact-work-fact', {
        sessionId: 'session-one', address: USAGE_SESSION_WORK_FACTS_SYSTEM_RECORD_ADDRESS,
    });
    const wake = { t: 'account-change' as const, changeKinds: [change.kind], entityIds: [change.entityId],
        sessionSystemRecords: [change.hint.sessionRecords] };
    expect(publishHomeAccountChangeWake('compact-home', wake, source).usageAccountingAffects).toBe(false);
    expect(publishHomeAccountChangeWake('compact-home', { ...wake, entityIds: [...wake.entityIds, 'self'] }, source)
        .usageAccountingAffects).not.toBe(false);
    expect(publishHomeAccountChangeWake('compact-home', { ...wake, changeKinds: ['account', 'session'],
        entityIds: [...wake.entityIds, 'session-one'] }, source).usageAccountingAffects).not.toBe(false);
});

describe('managed-machine Run settlement wake', () => {
    const changeKinds = ['account', 'automation'];
    const entityIds = ['workflow-run:run-1', buildAutomationRunSummaryChangeEntityIdV1('automation-1', 'run-1')];

    it('updates both Run projections without waking Settings or Profile', () => {
        const wake = { t: 'account-change' as const, changeKinds, entityIds };
        const update = UpdateContainerSchema.parse({ id: 'settled-run', seq: 1, createdAt: 1, body: wake });
        const event = publishHomeAccountChangeWake('run-home', wake, 'socket', undefined, update);

        expect(event).toMatchObject({ changeKinds, entityIds, automationRunsAffect: true,
            accountSettingsAffects: false, publicProfileAffects: false, connectedAccountProfileAffects: false,
            profileCatalogAffects: false });
    });

    it.each([
        { changeKinds: [...changeKinds, 'future-kind'], entityIds },
        { changeKinds, entityIds: [...entityIds, 'future-row'] },
        { changeKinds, entityIds: [...entityIds, 'self'] },
        { changeKinds, entityIds: [...entityIds, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1] },
        { changeKinds, entityIds: entityIds.slice(1) },
    ])('keeps coarse recovery when a change is unaddressed', wake => {
        const event = publishHomeAccountChangeWake('run-home', { t: 'account-change', ...wake }, 'socket');

        expect(event.entityIds).toBeUndefined();
        expect(event.changeKinds).toBeUndefined();
        expect(event.accountSettingsAffects).toBe(true);
        expect(event.publicProfileAffects).toBe(true);
    });
});

it('preserves changeKinds and entityIds on bounded mixed artifact+account deployment receipt wakes without coarsening', () => {
    const receiptEntityId = 'deployment-receipt:env-1:dep-1';
    const event = publishHomeAccountChangeWake('deploy-home', {
        t: 'account-change',
        changeKinds: ['artifact', 'account'],
        entityIds: ['artifact-1', receiptEntityId],
    }, 'socket');
    expect(event.changeKinds).toEqual(['artifact', 'account']);
    expect(event.entityIds).toEqual(['artifact-1', receiptEntityId]);

    // Unbounded / empty mixed wakes must still coarsen conservatively.
    const emptyMixed = publishHomeAccountChangeWake('deploy-home', {
        t: 'account-change',
        changeKinds: ['artifact', 'account'],
        entityIds: [],
    }, 'socket');
    expect(emptyMixed.changeKinds).toBeUndefined();
    expect(emptyMixed.entityIds).toBeUndefined();

    // Mixed session+account wakes with account-wide rows ('self' / 'teams') must stay coarse so syncEngine calls invalidateAll().
    for (const accountRow of ['self', 'teams'] as const) {
        const sessionMixed = publishHomeAccountChangeWake('deploy-home', {
            t: 'account-change',
            changeKinds: ['session', 'account'],
            entityIds: ['session-1', accountRow],
        }, 'socket');
        expect(sessionMixed.changeKinds).toBeUndefined();
        expect(sessionMixed.entityIds).toBeUndefined();
    }

    // Mixed artifact+account wakes with account-wide rows ('self' / 'teams') must stay coarse so workflowRunListInvalidation still invalidates.
    for (const accountRow of ['self', 'teams'] as const) {
        const artifactAccountWide = publishHomeAccountChangeWake('deploy-home', {
            t: 'account-change',
            changeKinds: ['artifact', 'account'],
            entityIds: ['artifact-1', accountRow],
        }, 'socket');
        expect(artifactAccountWide.changeKinds).toBeUndefined();
        expect(artifactAccountWide.entityIds).toBeUndefined();

        const artifactDeploymentPlusAccountWide = publishHomeAccountChangeWake('deploy-home', {
            t: 'account-change',
            changeKinds: ['artifact', 'account'],
            entityIds: ['artifact-1', receiptEntityId, accountRow],
        }, 'socket');
        expect(artifactDeploymentPlusAccountWide.changeKinds).toBeUndefined();
        expect(artifactDeploymentPlusAccountWide.entityIds).toBeUndefined();
    }
});
