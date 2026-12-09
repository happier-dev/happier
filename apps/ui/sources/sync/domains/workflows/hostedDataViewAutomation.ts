import { z } from 'zod/mini';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ANALYTICS_VIEW_ACTION_IDS, ANALYTICS_VIEWS_PLUGIN_ID } from '@happier-dev/protocol/artifacts/artifactActionIdsV1';
import { ArtifactActionOutputSchemasV1 } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import type { AutomationCloudDataViewTarget } from '@happier-dev/protocol/automations/automationApiV3';
import { AutomationDefinitionDisplayV1Schema } from '@happier-dev/protocol/automations/automationDefinitionDisplayV1';
import { AutomationTriggerReferenceV1Schema } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import type { AutomationTriggerDefinitionInput } from '@happier-dev/protocol/automations/automationTriggerDefinition';
import { HostedDataViewPublishSuccessV1Schema } from '@happier-dev/protocol/dataViews/hostedDataViewActionsV1';

import { requestHostedTermsAcceptance } from '@/components/account/auth/requestHostedTermsAcceptance';
import { randomUUID } from '@/platform/randomUUID';
import { createAutomationDefinition } from '@/sync/api/automations/apiAutomations';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import { t } from '@/text';

import { callWorkflowAction } from './callWorkflowAction';
import { WorkflowActionError } from './workflowActionError';

const hostedConsentResult = z.pick(HostedDataViewPublishSuccessV1Schema, { id: true, revision: true });
const hostedConsentAction = {
    pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.hostedConsent,
};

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
            const { artifact } = await callWorkflowAction({
                actionId: 'artifact.get', input: { artifactId: draft.artifactId },
                parseResult: ArtifactActionOutputSchemasV1['artifact.get'].parse, accountLifetime, signal,
            });
            const title = artifact?.header.title;
            if (!artifact || !title) throw new WorkflowActionError({ message: 'source_unavailable', rawCode: 'source_unavailable' });
            if (!await requestHostedTermsAcceptance(signal, t('workflows.triggers.hosted.consent', { title }))) return false;
            const { id, revision } = await callWorkflowAction({
                actionId: ACTION_INVOKE_ACTION_ID_V1, accountLifetime, signal, confirmed: true, parseResult: hostedConsentResult.parse,
                context: { surface: 'ui', authority: 'present_user', expectedAccountId: accountLifetime.scope.accountId },
                input: {
                    action: hostedConsentAction,
                    input: {
                        viewRef: { artifactId: artifact.artifactId, revision: artifact.revision },
                        consent: { cloudMayReadSource: true, cloudMayReadDatabaseLogin: true },
                        termsAcceptance: { version: HAPPIER_CLOUD_TERMS_VERSION },
                    },
                },
            });
            // A retry after the Automation write failed uses the already admitted publication.
            draft.publishedView = { title, target: { dataViewId: id, revision } };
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
