import {
    AnalyticsViewHostedConsentResultV1Schema,
    AnalyticsViewUpdateResultV1Schema,
    openAnalyticsViewArtifact,
    type AnalyticsViewHostedConsentInputV1,
    type AnalyticsViewUpdateInputV1,
} from '@happier-dev/database-protocol/v1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { AutomationCloudDataViewTarget } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationDefinitionDisplayV1Schema } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';

import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { resolveCurrentContributedAction } from '@/components/appShell/currentUiContext/contributedActionInvocation';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { randomUUID } from '@/platform/randomUUID';
import { createAutomationDefinition, getAutomationDefinition, reconcileAutomationDefinition } from '@/sync/api/automations/apiAutomations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import { t } from '@/text';
import { normalizeNonEmptyString } from '@/utils/strings/normalizeNonEmptyString';

import { callWorkflowAction } from './callWorkflowAction';
import { WorkflowActionError } from './workflowActionError';

type ViewOperation = Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal: AbortSignal }>;

async function readViewArtifact(artifactId: string, operation: ViewOperation) {
    const { artifact } = await callWorkflowAction({
        actionId: 'artifact.get', input: { artifactId },
        parseResult: ArtifactActionOutputSchemasV1['artifact.get'].parse, ...operation,
    });
    if (!artifact) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
    return artifact;
}

function requestViewConsent(title: string, signal: AbortSignal) {
    return requestHostedTermsAcceptance(signal, t('workflows.triggers.hosted.consent', { title }));
}

function viewAuthoringContext({ scope }: ServerAccountScopeLifetime) {
    const authoringAction = resolveCurrentContributedAction(
        () => readCurrentAppShellPluginUiProjection({ scope, declarationsOnly: true }),
        { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.hostedConsent },
    );
    const machineId = authoringAction ? null : resolveUiAccountActionFallbackMachineId(scope);
    return {
        surface: 'ui', authority: 'present_user', expectedAccountId: scope.accountId,
        ...(machineId ? { externalActionTarget: { kind: 'machine', machineId } } : {}),
    } as const;
}

async function publishConsentedView(
    viewRef: AnalyticsViewHostedConsentInputV1['viewRef'],
    operation: ViewOperation,
    context: ReturnType<typeof viewAuthoringContext>,
): Promise<AutomationCloudDataViewTarget> {
    const { id, revision } = await callWorkflowAction({
        actionId: ACTION_INVOKE_ACTION_ID_V1, ...operation, confirmed: true, parseResult: AnalyticsViewHostedConsentResultV1Schema.parse,
        context,
        input: {
            action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.hostedConsent },
            input: {
                viewRef,
                consent: { cloudMayReadSource: true, cloudMayReadDatabaseLogin: true },
                termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
            } satisfies AnalyticsViewHostedConsentInputV1,
        },
    });
    return { dataViewId: id, revision };
}

export function newHostedDataViewAutomationDraft(artifactId: string) {
    return {
        artifactId,
        ...AutomationTriggerReferenceV1Schema.parse({ automationId: randomUUID(), triggerId: randomUUID() }),
        publishedView: null as null | { title: string; target: AutomationCloudDataViewTarget },
    };
}

export async function saveHostedDataViewAutomation(
    draft: ReturnType<typeof newHostedDataViewAutomationDraft>,
    trigger: Extract<AutomationTriggerDefinitionInput, { kind: 'schedule' }>,
    accountLifetime: ServerAccountScopeLifetime,
): Promise<boolean> {
    const operation = new AbortController();
    const retirement = accountLifetime.onRetire(() => operation.abort());
    const signal = operation.signal;
    try {
        if (!draft.publishedView) {
            const artifact = await readViewArtifact(draft.artifactId, { accountLifetime, signal });
            const title = normalizeNonEmptyString(artifact.header.title);
            if (!title) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
            if (!await requestViewConsent(title, signal)) return false;
            const target = await publishConsentedView({ artifactId: artifact.artifactId, revision: artifact.revision },
                { accountLifetime, signal }, viewAuthoringContext(accountLifetime));
            // A retry after the Automation write failed uses the already admitted publication.
            draft.publishedView = { title, target };
        }
        const name = AutomationDefinitionDisplayV1Schema.shape.name.safeParse(draft.publishedView.title);
        const transport = await captureActionAccountTransport(accountLifetime.scope, signal);
        try {
            await createAutomationDefinition(transport.credentials, {
                automationId: draft.automationId, name: name.success ? name.data : t('workflows.triggers.hosted.view'), enabled: true,
                cloudDataView: draft.publishedView.target, assignments: [],
                observationOnly: { kind: 'observationOnly', templateVersion: 1 },
                triggers: [{ triggerId: draft.triggerId, trigger }],
            }, { ...transport, serverId: accountLifetime.scope.serverId, invocationSignal: signal });
        } finally {
            transport.dispose();
        }
        return true;
    } finally {
        retirement.dispose();
    }
}

export async function renewHostedDataViewAutomation(
    target: Readonly<{ automationId: string; artifactId: string }>,
    draft: { publishedView: AutomationCloudDataViewTarget | null },
    operation: ViewOperation,
): Promise<boolean> {
    const { accountLifetime, signal } = operation;
    if (!draft.publishedView) {
        const view = openAnalyticsViewArtifact(await readViewArtifact(target.artifactId, operation));
        if (!await requestViewConsent(view.title, signal)) return false;
        const { artifactId, revision, title, source, presentation, parameters } = view;
        const context = viewAuthoringContext(accountLifetime);
        const saved = await callWorkflowAction({
            actionId: ACTION_INVOKE_ACTION_ID_V1, ...operation, confirmed: true, parseResult: AnalyticsViewUpdateResultV1Schema.parse,
            context,
            input: {
                action: { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.update },
                input: {
                    artifactId, expectedRevision: revision, title, source, presentation,
                    ...(parameters === undefined ? {} : { parameters }),
                } satisfies AnalyticsViewUpdateInputV1,
            },
        });
        draft.publishedView = await publishConsentedView({ artifactId: saved.artifactId, revision: saved.revision }, operation, context);
    }

    const transport = await captureActionAccountTransport(accountLifetime.scope, signal);
    try {
        const context = { ...transport, serverId: accountLifetime.scope.serverId, invocationSignal: signal };
        const definition = await getAutomationDefinition(transport.credentials, target.automationId, context);
        await reconcileAutomationDefinition(transport.credentials, target.automationId, {
            expectedTemplateVersion: definition.templateVersion,
            name: definition.name,
            description: definition.description,
            enabled: definition.enabled,
            cloudDataView: draft.publishedView,
            assignments: definition.assignments.map(({ machineId, enabled, priority }) => ({ machineId, enabled, priority })),
            triggers: definition.triggers.map(({ id, revision }) => ({ kind: 'existing', triggerId: id, expectedRevision: revision })),
            removedTriggers: [],
        }, context);
    } finally {
        transport.dispose();
    }
    return true;
}
