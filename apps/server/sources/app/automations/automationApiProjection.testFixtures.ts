import type { DeploymentEnvironmentRefV1 } from '@happier-dev/protocol/deployments/deploymentEnvironmentRefV1';
import { AutomationStoredWorkflowDefinitionRecipeV2Schema } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';
import { toAutomationDefinitionDetailApiDto } from './automationApiProjection';

/** Database boundary row shared by projection and composed UI reader tests. */
const DATE = new Date("2026-08-10T12:00:00.000Z");
const V2_TEMPLATE_CIPHERTEXT = JSON.stringify({
    kind: "happier_automation_template_plain_v1", payload: { prompt: "daily" },
});

export function createAutomationProjectionScheduleFixture() {
    return {
        id: "automation-schedule",
        accountId: "account-1",
        cloudSiteId: null,
        cloudJobKind: null,
        cloudDataViewId: null,
        cloudDataViewRevision: null,
        cloudScheduledPostId: null,
        cloudMediaHandoffs: null,
        cloudGrowthTarget: null,
        cloudTeamId: null,
        workflowDefinitionId: null,
        scopeSessionId: null,
        name: "Daily summary",
        description: null,
        enabled: true,
        targetType: "new_session" as const,
        templateCiphertext: V2_TEMPLATE_CIPHERTEXT,
        templateVersion: 2,
        lastRunAt: null,
        createdAt: DATE,
        updatedAt: DATE,
        assignments: [{ machineId: "machine-1", enabled: true, priority: 0, updatedAt: DATE }],
        triggers: [{
            id: "trigger-schedule",
            automationId: "automation-schedule",
            kind: "schedule" as const,
            enabled: true,
            revision: 1,
            deletedAt: null,
            scheduleKind: "interval" as const,
            scheduleExpr: null,
            everyMs: 60_000,
            timezone: null,
            nextRunAt: DATE,
            eventPluginId: null,
            eventLocalId: null,
            sourceSelectorId: null,
            sourceContractVersion: null,
            observationTransport: null,
            webhookEndpointId: null,
            observationStartsAt: null,
            watcherMachineId: null,
            watcherMachineInstallationId: null,
            watcherPluginId: null,
            watcherMaterializationId: null,
            definitionEnvelope: null,
            sessionLifecycleFilterJson: null,
            sessionLifecycleEventsJson: null,
            sessionLifecyclePolicyKind: null,
            sessionLifecycleMatchCount: null,
            remainingOccurrences: null,
            sourceSessionId: null,
            sourceTurnId: null,
            createdAt: DATE,
            updatedAt: DATE,
            eventSourceStatus: null,
        }],
    };
}


/** Same selected Cloud Social row and detached Workflow shape as automationCloudRun.sqlite.integration.spec.ts. */
export function createSavedWorkflowPlacementProjectionFixture(placement: 'cloud' | 'machine' | 'older-server', environment?: DeploymentEnvironmentRefV1) {
    const base = createAutomationProjectionScheduleFixture();
    const recipe = AutomationStoredWorkflowDefinitionRecipeV2Schema.parse({ v: 2, templateVersion: 1, triggerEvidence: null,
        ...(environment ? { deploymentEnvironment: environment } : {}),
        workflow: { t: 'plain', v: { workspace: { directory: '/actual-project' }, executionTarget: { kind: 'detached_run' },
            inlineDefinition: { version: 1, blocks: [{ kind: 'action', id: 'notice', actionId: 'notifications.notify_me',
                input: { message: { kind: 'literal', value: 'Social post' } } }] } } } });
    const projected = toAutomationDefinitionDetailApiDto({ ...base, id: `placement-${placement}`, accountId: 'account-a',
        targetType: null, templateVersion: 1, templateCiphertext: JSON.stringify(recipe),
        cloudJobKind: placement === 'cloud' ? environment ? 'seo_crawl' : 'social_publish' : null,
        cloudSiteId: placement === 'cloud' ? '11111111-1111-4111-8111-111111111111' : null,
        cloudScheduledPostId: placement === 'cloud' && !environment ? '22222222-2222-4222-8222-222222222222' : null,
        triggers: placement === 'cloud' ? base.triggers.map(trigger => ({ ...trigger, scheduleKind: 'once' as const,
            everyMs: null, scheduledAt: new Date(Date.now() + 86_400_000), nextRunAt: new Date(Date.now() + 86_400_000) })) : base.triggers,
        assignments: placement === 'cloud' ? [] : [{ machineId: 'm1', enabled: true, priority: 0, updatedAt: new Date(1) }],
    }, { mode: 'plain', version: 1, contentKeyFingerprint: null }, null);
    // Omission models an older server, without authoring the replacement field.
    if (placement === 'older-server') Reflect.deleteProperty(projected, 'executionPlacement');
    return projected;
}
