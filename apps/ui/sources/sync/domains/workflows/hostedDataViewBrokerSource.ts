import {
    ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1, DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1,
    DatabaseConnectionSavedSecretReadResultV1Schema, SAVED_DATABASE_QUERY_READ_ACTION_V1, SavedDatabaseQueryReadResultV1Schema,
    bindSavedDatabaseQueryParametersV1, computeSavedDatabaseQueryContentDigestV1, isDatabaseQueryAnalyticsViewV1,
    resolveAnalyticsViewAlertSeriesV1, resolveAnalyticsViewHostedSourceV1, resolveHostedDatabaseViewDeliveryProjectionV1,
    type SavedAnalyticsViewV1,
} from '@happier-dev/database-protocol/v1';
import { HAPPIER_CLOUD_TERMS_VERSION } from '@happier-dev/protocol/auth/hostedTermsAcceptance';
import { readBrokerSavedSecretConsentV1, type HostedWorkerSecretPinV1 } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { parseSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import { ACTION_INVOKE_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import type { BrokerDataViewDeliveryOperandV1 } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { BrokerAnalyticsViewDefinitionV1Schema } from '@happier-dev/protocol/dataViews/brokerDataViewDeliveryV1';
import { DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1 } from '@happier-dev/protocol/deployments/deploymentActionIdsV1';
import { DeploymentEnvironmentGetResultV1Schema } from '@happier-dev/protocol/deployments/deploymentActionsV1';
import type { PluginContributionIdentityV1 } from '@happier-dev/protocol/plugins/contribution-identity';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { Modal } from '@/modal';
import { readCurrentOwnedDeploymentSavedSecretBrokerEntry, readOwnedDeploymentSavedSecretBrokerEntry } from '@/sync/ops/settings/deploymentSavedSecretBroker';
import { allocateSavedSecretResourceIdInContext, createSavedSecretResource, updateSavedSecretResource } from '@/sync/ops/settings/savedSecretResourceOperations';
import { t } from '@/text';

import { callWorkflowAction } from './callWorkflowAction';
import { brokerRefusal } from './hostedDataViewDeliveryBroker';
import { WorkflowActionError } from './workflowActionError';
import type { HostedDataViewAutomationDelivery } from './hostedDataViewDeliveryBroker';

const dataViewQueryConsent = { service: 'always_on', purpose: 'data_view_query' } as const;

export type ScheduleCredentialDraft = { reviewedResourceId?: string; saved?: HostedWorkerSecretPinV1 };

type Operation = Readonly<{ accountLifetime: ServerAccountScopeLifetime; signal: AbortSignal }>;

export async function readHostedDataViewBrokerSource(
    view: SavedAnalyticsViewV1, deliveryKind: HostedDataViewAutomationDelivery['kind'], homeId: string,
    account: LazyActionAccountContext, operation: Operation,
    contextFor: (identity: PluginContributionIdentityV1) => NonNullable<Parameters<typeof callWorkflowAction>[0]['context']>,
    credentialDraft?: ScheduleCredentialDraft,
    previousCredential?: HostedWorkerSecretPinV1,
    editing = false,
) {
    const projectionIntent = deliveryKind === 'read' ? undefined : deliveryKind;
    if (view.access !== 'owner' || view.ownerAccountId !== account.accountId) brokerRefusal('data_view_access_denied');
    if (deliveryKind === 'alert') {
        const series = resolveAnalyticsViewAlertSeriesV1(view);
        if (!series.ok) brokerRefusal(series.code);
    }
    const hosted = resolveAnalyticsViewHostedSourceV1(view.source);
    if (hosted.kind === 'machine_only') brokerRefusal(hosted.code);
    if (hosted.kind === 'analytics_view' && !isDatabaseQueryAnalyticsViewV1(view)) {
        const { environmentId, serverId } = hosted.definition.input;
        if (!areServerProfileIdentifiersEquivalent(serverId, operation.accountLifetime.scope.serverId)) {
            brokerRefusal('broker_scope_mismatch');
        }
        const loaded = await callWorkflowAction({
            actionId: DEPLOYMENT_ENVIRONMENT_GET_ACTION_ID_V1, ...operation,
            input: { serverId, environmentId }, parseResult: DeploymentEnvironmentGetResultV1Schema.parse,
        });
        if (!loaded.ok) brokerRefusal('errorCode' in loaded && typeof loaded.errorCode === 'string' ? loaded.errorCode : loaded.error);
        if (loaded.environment.id !== environmentId) brokerRefusal('broker_scope_mismatch');
        const definition = BrokerAnalyticsViewDefinitionV1Schema.safeParse({
            ...hosted.definition, input: { ...hosted.definition.input, serverId: homeId },
            // Every kind of delivery shows the View's own measure; without it a kept report can't be drawn.
            measure: view.presentation.measure,
        });
        if (!definition.success) brokerRefusal('data_view_invalid_request');
        return { source: {
            kind: 'analytics_view' as const, projectId: loaded.environment.projectSourceId, environmentId, definition: definition.data,
        }, entries: [], scheduleCredential: undefined };
    }
    if (hosted.kind !== 'database_query' || !isDatabaseQueryAnalyticsViewV1(view)) brokerRefusal('data_view_invalid_request');

    const { savedQuery } = hosted;
    const query = await callWorkflowAction({
        actionId: ACTION_INVOKE_ACTION_ID_V1, ...operation, confirmed: true, parseResult: SavedDatabaseQueryReadResultV1Schema.parse,
        context: contextFor(SAVED_DATABASE_QUERY_READ_ACTION_V1),
        input: { action: SAVED_DATABASE_QUERY_READ_ACTION_V1, input: savedQuery },
    });
    if (query.status !== 'verified') brokerRefusal(ANALYTICS_VIEW_HOSTED_REQUIRES_VERIFIED_REVISION_V1);
    const { sql, parameters } = query;
    if (sql === undefined) brokerRefusal('analytics_view_source_definition_unavailable');
    const exact = { connectionRef: query.connectionRef, sql, parameters };
    if (savedQuery.ownerAccountId !== account.accountId || query.ownerAccountId !== savedQuery.ownerAccountId
        || query.rowId !== savedQuery.rowId || query.revision !== savedQuery.revision
        || query.connectionRef.ownerAccountId !== account.accountId
        || computeSavedDatabaseQueryContentDigestV1(exact) !== query.contentDigest) brokerRefusal('broker_scope_mismatch');
    const { connectionRef, statement } = bindSavedDatabaseQueryParametersV1({ parameters: view.parameters ?? [] }, exact);
    const connection = await callWorkflowAction({
        actionId: ACTION_INVOKE_ACTION_ID_V1, ...operation, confirmed: true,
        parseResult: DatabaseConnectionSavedSecretReadResultV1Schema.parse,
        context: contextFor(DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1),
        input: { action: DATABASE_CONNECTION_SAVED_SECRET_READ_ACTION_V1, input: connectionRef },
    });
    const { engine, sharedSecretRef } = connection;
    if (engine !== 'postgresql' && engine !== 'mysql') brokerRefusal('data_view_invalid_request');
    const reference = sharedSecretRef === undefined ? undefined : parseSavedSecretRefV1(sharedSecretRef);
    const resourceId = reference?.kind === 'shared_resource' ? reference.resourceId : undefined;
    const { signal } = operation;
    const primary = !previousCredential && !credentialDraft?.saved && resourceId !== undefined
        ? await readCurrentOwnedDeploymentSavedSecretBrokerEntry(account, resourceId, signal, null) : null;
    const ref = primary?.entry.signedEntry.entry.ref;
    const eligible = primary && ref && 'savedSecret' in ref && readBrokerSavedSecretConsentV1(ref).purpose === dataViewQueryConsent.purpose
        ? primary.entry : undefined;
    const scheduleCredential = eligible ? undefined
        : await prepareScheduleCredential(account, operation, connection.label, credentialDraft, previousCredential, editing);
    if (scheduleCredential === null) return null;
    const entry = eligible ?? (scheduleCredential
        && await readOwnedDeploymentSavedSecretBrokerEntry(account, { ...scheduleCredential, consent: dataViewQueryConsent }, signal));
    if (!entry) brokerRefusal('offline_delivery_requires_home_custody');
    const definition = { statement, connectionRef, parameters, ...resolveHostedDatabaseViewDeliveryProjectionV1(view, projectionIntent) };
    const source = {
        kind: 'database_query', engine, savedQuery, definition, entryDigest: entry.entryDigest,
    } satisfies BrokerDataViewDeliveryOperandV1['source'];
    return { source, entries: [entry], scheduleCredential };
}

async function prepareScheduleCredential(
    account: LazyActionAccountContext, { accountLifetime, signal }: Operation, connectionLabel: string | undefined,
    draft: ScheduleCredentialDraft | undefined, previous: HostedWorkerSecretPinV1 | undefined, editing: boolean,
): Promise<HostedWorkerSecretPinV1 | null> {
    if (draft?.saved) return draft.saved;
    if (previous && !editing) return previous;
    if (!draft || (!previous && connectionLabel === undefined)) brokerRefusal('offline_delivery_requires_home_custody');

    const value = await Modal.prompt(t('workflows.bi.hostedBrokerDatabaseLogin'),
        t('workflows.bi.hostedBrokerDatabaseLoginBody'), { inputType: 'secure-text', confirmText: t('common.continue') });
    signal.throwIfAborted();
    account.assertCurrent();
    if (value === null) return null;
    if (!value.trim()) {
        if (previous) return previous;
        brokerRefusal('offline_delivery_requires_home_custody');
    }
    const scope = accountLifetime.scope;
    const termsAcceptance = { version: HAPPIER_CLOUD_TERMS_VERSION };
    if (previous) {
        const { resourceId, resourceRevision } = previous;
        const result = await updateSavedSecretResource({
            scope, resourceId, expectedRevision: resourceRevision, nextValue: value, termsAcceptance, signal,
        });
        if (!result.ok) refuseCredentialWrite(result);
        return draft.saved = { resourceId, resourceRevision: resourceRevision + 1 };
    }
    const reviewedResourceId = draft.reviewedResourceId ??= await allocateSavedSecretResourceIdInContext(account);
    const result = await createSavedSecretResource({
        scope, name: `${connectionLabel} · ${t('workflows.triggers.popover.expression')}`, kind: 'password', value, accountGrants: [], teamGrants: [], groupGrants: [],
        hostedWorkerConsents: [dataViewQueryConsent], reviewedResourceId, termsAcceptance, signal,
    });
    if (!result.ok) refuseCredentialWrite(result);
    return draft.saved = { resourceId: reviewedResourceId, resourceRevision: result.revision };
}

function refuseCredentialWrite(result: Readonly<{ reason: string; failure?: { code: string; actionFailure?: WorkflowActionError['actionFailure'] } }>): never {
    const code = result.failure?.code ?? (result.reason === 'changed' ? 'resource_changed' : 'offline_delivery_requires_home_custody');
    throw new WorkflowActionError({ rawCode: code, message: code, actionFailure: result.failure?.actionFailure });
}
