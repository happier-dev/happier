import * as React from 'react';
import { parseSavedSecretCatalogReferenceV1, type SavedSecretCatalogEntryV1, type SavedSecretGrantAutomationScopeV1 } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';

import type { ActionApprovalRegistration } from '@/components/approvals/actionApprovalContinuation';
import { sessionAccessSubjectKey } from '@/components/sessions/access/projectSessionAccessEditorSnapshot';
import { savedSecretAudiencePresentations } from '@/components/sharing/secrets/useSavedSecretShareController';
import { Switch } from '@/components/ui/forms/Switch';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { useTeamGroupNameProjectionDisplayNames } from '@/hooks/teams/useTeamGroupDisplayNames';
import { readSavedSecretCatalogMetadataInContext } from '@/sync/api/account/apiSavedSecretCatalog';
import { withProfileAccount } from '@/sync/api/account/apiProfileCatalog';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { setSavedSecretResourceGrants } from '@/sync/ops/settings/savedSecretResourceOperations';
import { isTeamActionApprovalPendingError } from '@/sync/ops/teams/teamActionClient';
import { subscribeHomeAccountChange } from '@/sync/runtime/orchestration/homeAccountChange';
import { t } from '@/text';

export function SavedSecretAutomationScopeSharing(props: Readonly<{
    scope: ServerAccountScope;
    entry: SavedSecretCatalogEntryV1;
    sharedWithTeamId?: string;
    disabled: boolean;
    onPendingChange?: (pending: boolean) => void;
    onSaved: () => Promise<void>;
    requestApproval?: (registration: ActionApprovalRegistration) => void;
}>) {
    const { entry, sharedWithTeamId } = props;
    const { serverId, accountId } = props.scope;
    const { ref, revision } = entry;
    const parsed = parseSavedSecretCatalogReferenceV1(ref);
    const resourceId = parsed?.kind === 'shared_resource' ? parsed.id : null;
    const [projection, setProjection] = React.useState<SavedSecretCatalogEntryV1 | null>(null);
    const [failure, setFailure] = React.useState<string | null>(null);
    const lifetime = React.useRef<AbortController | null>(null);
    const pending = React.useRef(false);
    const [saving, setSaving] = React.useState(false);

    React.useEffect(() => {
        if (resourceId === null || revision === null) return;
        const abort = new AbortController();
        lifetime.current = abort;
        let inFlight: AbortController | undefined;
        const read = () => {
            inFlight?.abort();
            const request = new AbortController();
            inFlight = request;
            void withProfileAccount({ serverId, accountId }, request.signal, context =>
                readSavedSecretCatalogMetadataInContext(context, request.signal, { automationScopesResourceId: resourceId, sharedWithTeamId }))
                .then(result => {
                    if (request.signal.aborted || !result.ok) return;
                    const current = result.resources.find(row => 'ref' in row && row.ref === ref && row.revision === revision);
                    setProjection(current && 'ref' in current && current.automationScopes ? current : null);
                }, () => {
                    // Older Homes may reject this optional projection.
                });
        };
        const unsubscribe = subscribeHomeAccountChange(event => {
            if (event.changeKinds?.includes('savedSecretResource') && event.entityIds?.includes(resourceId)) read();
        }, { serverIds: [serverId] });
        read();
        return () => {
            unsubscribe();
            inFlight?.abort();
            abort.abort();
        };
    }, [accountId, ref, resourceId, revision, serverId, sharedWithTeamId]);

    const audience = React.useMemo(() => projection?.audience ?? {
        accounts: [],
        teams: projection?.accessSources.filter(source => source.kind === 'team') ?? [],
        groups: projection?.accessSources.filter(source => source.kind === 'group') ?? [],
    }, [projection]);
    const groupLabels = React.useMemo(() => audience.groups.map(group => ({ id: group.groupId, name: group.name })), [audience]);
    const openedGroupLabels = useTeamGroupNameProjectionDisplayNames({ scope: props.scope, groups: groupLabels });
    const principals = savedSecretAudiencePresentations(audience, accountId, null, openedGroupLabels);
    const scopes = projection?.ref === ref && projection.revision === revision ? projection.automationScopes : undefined;
    if (!scopes?.length) return null;

    const change = async (automationScope: SavedSecretGrantAutomationScopeV1) => {
        const active = lifetime.current;
        if (!active || active.signal.aborted || pending.current || props.disabled || resourceId === null || revision === null) return;
        pending.current = true;
        setSaving(true);
        props.onPendingChange?.(true);
        setFailure(null);
        const fallback = t('secrets.catalog.operationFailed');
        const finish = async () => {
            if (active.signal.aborted) return;
            const key = sessionAccessSubjectKey(automationScope.grant);
            setProjection(current => !current ? current : {
                ...current,
                automationScopes: current.automationScopes?.map(item =>
                    sessionAccessSubjectKey(item.grant) === key ? automationScope : item),
            });
            await props.onSaved();
        };
        try {
            const result = await setSavedSecretResourceGrants({
                scope: props.scope, resourceId, expectedRevision: revision, automationScope, onApprovalSucceeded: finish,
            });
            if (active.signal.aborted) return;
            if (result.ok) await finish();
            else setFailure(resolveActionExecutionErrorMessage(result.failure, fallback));
        } catch (cause) {
            if (active.signal.aborted) return;
            if (isTeamActionApprovalPendingError(cause) && props.requestApproval) props.requestApproval(cause.registration);
            else setFailure(resolveActionExecutionErrorMessage(cause, fallback));
        } finally {
            pending.current = false;
            if (!active.signal.aborted) {
                setSaving(false);
                props.onPendingChange?.(false);
            }
        }
    };
    const controls = <>
        {scopes.map(({ grant, allowed }) => {
            const key = sessionAccessSubjectKey(grant);
            return <Item key={key} title={t('secrets.catalog.allowTeamAutomations')}
                subtitle={principals[key]?.displayName ?? (grant.kind === 'group' ? grant.groupId : undefined)}
                rightElement={<Switch testID={`saved-secret-automation-scope-${key}`} value={allowed}
                    onValueChange={(next) => { void change({ grant, allowed: next }); }}
                    disabled={saving || props.disabled} />} />;
        })}
        {failure ? <SurfaceStateCard size="line" kind="error" title={failure} accessibilitySemantics="alert" /> : null}
    </>;
    return sharedWithTeamId ? <ItemGroup title={t('secretsSettings.sharingTitle')}>{controls}</ItemGroup> : controls;
}
