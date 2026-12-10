import {
    AnalyticsViewHostedConsentResultV1Schema,
    AnalyticsViewUpdateResultV1Schema,
    openAnalyticsViewArtifact,
    resolveAnalyticsViewHostedSourceV1,
    type AnalyticsViewHostedConsentInputV1,
    type AnalyticsViewUpdateInputV1,
    type SavedAnalyticsViewV1,
} from '@happier-dev/database-protocol/v1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { AutomationCloudDataViewTarget } from '@happier-dev/protocol/automations/automationApiV3';
import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';

import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { resolveCurrentContributedAction } from '@/components/appShell/currentUiContext/contributedActionInvocation';
import { readCurrentAppShellPluginUiProjection } from '@/components/appShell/plugins/committedPluginUiProjection';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { resolveUiAccountActionFallbackMachineId } from '@/sync/ops/actions/accountActionDeps';
import { t } from '@/text';

import { callWorkflowAction } from './callWorkflowAction';
import { WorkflowActionError } from './workflowActionError';
import { addWorkflowTrigger, listWorkflowTriggerSets, updateWorkflowTrigger } from './workflowTriggerActions';

type ViewOperation = Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal: AbortSignal }>;

async function readViewArtifact(artifactId: string, operation: ViewOperation) {
    const { artifact } = await callWorkflowAction({
        actionId: 'artifact.get', input: { artifactId },
        parseResult: ArtifactActionOutputSchemasV1['artifact.get'].parse, ...operation,
    });
    if (!artifact) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
    return artifact;
}

async function requestViewConsent(
    { source, title }: SavedAnalyticsViewV1,
    signal: AbortSignal,
): Promise<AnalyticsViewHostedConsentInputV1['consent'] | null> {
    const hosted = resolveAnalyticsViewHostedSourceV1(source);
    if (hosted.kind === 'machine_only') throw new WorkflowActionError({ message: hosted.code, rawCode: hosted.code });
    const needsDatabaseLogin = hosted.kind === 'database_query';
    const label = needsDatabaseLogin ? t('workflows.triggers.hosted.consent', { title })
        : t('workflows.triggers.hosted.sourceConsent', { title });
    if (!await requestHostedTermsAcceptance(signal, label)) return null;
    return { cloudMayReadSource: true, ...(needsDatabaseLogin ? { cloudMayReadDatabaseLogin: true } : {}) };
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
    consent: AnalyticsViewHostedConsentInputV1['consent'],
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
                consent,
                termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
            } satisfies AnalyticsViewHostedConsentInputV1,
        },
    });
    return { dataViewId: id, revision };
}

export function newHostedDataViewAutomationDraft(artifactId: string) {
    return {
        artifactId,
        actionRequestId: randomUUID(),
        publishedView: null as AutomationCloudDataViewTarget | null,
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
            const view = openAnalyticsViewArtifact(await readViewArtifact(draft.artifactId, { accountLifetime, signal }));
            const consent = await requestViewConsent(view, signal);
            if (!consent) return false;
            // A retry after the Automation write failed uses the already admitted publication.
            draft.publishedView = await publishConsentedView({ artifactId: view.artifactId, revision: view.revision },
                consent, { accountLifetime, signal }, viewAuthoringContext(accountLifetime));
        }
        await addWorkflowTrigger({
            cloudDataView: draft.publishedView,
            observationOnly: { kind: 'observationOnly' },
            trigger,
        }, { accountLifetime, signal, context: { actionRequestId: draft.actionRequestId } });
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
        const consent = await requestViewConsent(view, signal);
        if (!consent) return false;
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
        draft.publishedView = await publishConsentedView({ artifactId: saved.artifactId, revision: saved.revision }, consent, operation, context);
    }

    const sets = await listWorkflowTriggerSets({ automationId: target.automationId }, { accountLifetime, signal });
    const definition = sets.find(set => set.automationId === target.automationId);
    if (!definition) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
    await updateWorkflowTrigger({
        automationId: target.automationId, expectedRevision: definition.revision,
        patch: { cloudDataView: draft.publishedView },
    }, { accountLifetime, signal });
    return true;
}
