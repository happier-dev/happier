import * as React from 'react';

import type { SessionAccessCandidateRowModel, SessionAccessDirectoryKind, SessionAccessGrantOperationModel } from '@/components/sessions/access/sessionAccessEditorTypes';
import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import { presentShareSheet } from '@/components/sharing/presentShareSheet';
import { formatSharePrincipalDisplayLine } from '@/components/sharing/sharePrincipalPresentation';
import { buildDirectorySelectionSection } from '@happier-dev/plugin-ui/components';
import { Item } from '@/components/ui/lists/Item';
import { resolvePressTriggerAnchor } from '@/components/ui/popover/resolvePointerMenuAnchor';
import { SELECTION_LIST_MODAL_MAX_HEIGHT, SelectionList, createDefaultDynamicSectionCache, resolveSelectionListModalHeightBehavior, type SelectionListOption, type SelectionListSectionDescriptor, type SelectionListStep } from '@/components/ui/selectionList';
import { Modal } from '@/modal';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { TeamAddress } from '@/sync/domains/teams/teamAddress';
import { getPreferredLanguage, t } from '@/text';

export type TeamCredentialAudiencePrincipal =
    | Readonly<{ kind: 'group'; id: string; name: string }>
    | Readonly<{ kind: 'member'; id: string; accountId: string; name: string }>;
export type TeamCredentialAudiencePrincipalKind = TeamCredentialAudiencePrincipal['kind'];

const EMPTY_OPERATIONS: Readonly<Record<string, SessionAccessGrantOperationModel>> = Object.freeze({});

function optionFromRow(
    row: SessionAccessCandidateRowModel,
    excludedGroupIds: ReadonlySet<string>,
    excludedMemberIds: ReadonlySet<string>,
    choose: (principal: TeamCredentialAudiencePrincipal) => void,
): SelectionListOption | null {
    if (row.teamMembership) {
        if (excludedMemberIds.has(row.teamMembership.teamMembershipId)) return null;
        const membership = row.teamMembership;
        return {
            id: `member:${membership.teamMembershipId}`,
            testID: `team-credential-audience-pick-member:${membership.teamMembershipId}`,
            label: row.principal.displayName,
            subtitle: row.principal.secondaryLabel,
            accessibilityLabel: row.principal.accessibilityLabel,
            onSelect: () => choose({ kind: 'member', id: membership.teamMembershipId, accountId: membership.accountId, name: formatSharePrincipalDisplayLine(row.principal) }),
        };
    }
    if (row.teamGroup) {
        if (excludedGroupIds.has(row.teamGroup.teamGroupId)) return null;
        const group = row.teamGroup;
        return {
            id: `group:${group.teamGroupId}`,
            testID: `team-credential-audience-pick-group:${group.teamGroupId}`,
            label: row.principal.displayName,
            subtitle: row.principal.secondaryLabel,
            accessibilityLabel: row.principal.accessibilityLabel,
            onSelect: () => choose({ kind: 'group', id: group.teamGroupId, name: row.principal.displayName }),
        };
    }
    return null;
}

function PickerContent(props: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    excludedGroupIds: readonly string[];
    excludedMemberIds: readonly string[];
    allowedKinds: readonly TeamCredentialAudiencePrincipalKind[];
    label?: string;
    onChoose: (principal: TeamCredentialAudiencePrincipal) => void;
    onClose: () => void;
}>) {
    const [query, setQuery] = React.useState('');
    // Cached options close this picker and update its caller's draft.
    const [dynamicSectionCache] = React.useState(createDefaultDynamicSectionCache);
    const allowedDirectoryKinds = React.useMemo<readonly SessionAccessDirectoryKind[]>(() => (
        props.allowedKinds.map((kind) => kind === 'member' ? 'account' : 'group')
    ), [props.allowedKinds]);
    const directory = useSessionAccessDirectory({
        scope: props.scope,
        availability: 'available',
        contextTeams: [],
        operations: EMPTY_OPERATIONS,
        revision: 0,
        enabled: true,
        teamAddress: props.address,
        principalKinds: allowedDirectoryKinds,
    });
    const excludedGroups = React.useMemo(() => new Set(props.excludedGroupIds), [props.excludedGroupIds]);
    const excludedMembers = React.useMemo(() => new Set(props.excludedMemberIds), [props.excludedMemberIds]);
    const choose = React.useCallback((principal: TeamCredentialAudiencePrincipal) => {
        props.onClose();
        props.onChoose(principal);
    }, [props]);
    const visibleSources = directory.sections;
    const sections = visibleSources.map((source): SelectionListSectionDescriptor => buildDirectorySelectionSection({ loadingLabel: t('common.loading'),
        source,
        id: `team-credential-audience:${source.kind}`,
        title: source.title,
        resolverKey: JSON.stringify([source.resolverKey, props.excludedGroupIds, props.excludedMemberIds]),
        showSkeletonsOnFirstLoad: true,
        options: (rows) => rows.flatMap((row) => {
            const option = optionFromRow(row, excludedGroups, excludedMembers, choose);
            return option ? [option] : [];
        }),
    }));
    const rootStep: SelectionListStep = {
        id: 'team-credential-audience',
        inputPlaceholder: t('session.access.search'),
        emptyStateLabel: t('common.noMatches'),
        sections,
    };
    const pendingSource = visibleSources.find((source) => source.status === 'error')
        ?? visibleSources.find((source) => source.hasMore);

    return <SelectionList
        testID="team-credential-audience-picker"
        rootStep={rootStep}
        dynamicSectionCache={dynamicSectionCache}
        inputValue={query}
        onChangeInputValue={setQuery}
        listAccessibilityLabel={props.label ?? t('teams.credentials.audience.add')}
        maxHeight={SELECTION_LIST_MODAL_MAX_HEIGHT}
        heightBehavior={resolveSelectionListModalHeightBehavior()}
        keyboardHintsEnabled
        onRequestClose={props.onClose}
        onSelect={() => {}}
        pagination={pendingSource ? {
            hasMore: pendingSource.hasMore,
            loadingMore: pendingSource.loadingMore,
            requestKey: pendingSource.cursor,
            error: pendingSource.error?.message,
            onEndReached: () => directory.loadMore(pendingSource.kind),
            onRetry: () => directory.retry(pendingSource.kind),
            loadingLabel: t('common.loading'),
            moreLabel: t('session.access.browseMore'),
            retryLabel: t('common.retry'),
            endReachedLabel: t('session.access.allLoaded'),
        } : undefined}
    />;
}

export const TeamCredentialAudiencePicker = React.memo(function TeamCredentialAudiencePicker(props: Readonly<{
    scope: ServerAccountScope;
    address: TeamAddress;
    excludedGroupIds: readonly string[];
    excludedMemberIds: readonly string[];
    allowedKinds?: readonly TeamCredentialAudiencePrincipalKind[];
    label?: string;
    /** For a list whose rows carry marks. */
    icon?: React.ReactNode;
    disabled: boolean;
    onChoose: (principal: TeamCredentialAudiencePrincipal) => void;
    testID: string;
}>) {
    const modalIdRef = React.useRef<string | null>(null);
    const locale = getPreferredLanguage();
    const close = React.useCallback(() => {
        if (!modalIdRef.current) return;
        Modal.hide(modalIdRef.current);
        modalIdRef.current = null;
    }, []);
    // Choosing who gets access is the share sheet's job: it hangs from the row that opened it on wide
    // layouts and is a bottom sheet on a phone, like every other "who can use this" chooser.
    const open = React.useCallback((event?: unknown) => {
        if (props.disabled) return;
        close();
        const label = props.label ?? t('teams.credentials.audience.add');
        const anchor = resolvePressTriggerAnchor(event);
        modalIdRef.current = presentShareSheet({
            component: PickerContent,
            props: { ...props, allowedKinds: props.allowedKinds ?? ['member', 'group'] },
            title: label,
            testID: 'team-credential-audience-picker:modal',
            ...(anchor ? { anchor } : {}),
        });
    }, [close, locale, props]);
    React.useEffect(() => close, [close]);
    const label = props.label ?? t('teams.credentials.audience.add');
    return <Item testID={props.testID} title={label} icon={props.icon}
        accessibilityLabel={label} disabled={props.disabled} onPress={open} />;
});
