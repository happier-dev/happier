import * as React from 'react';
import { View } from 'react-native';
import { StyleSheet } from 'react-native-unistyles';
import { buildDirectorySelectionSection, ShareConnectedPeoplePrompt, SharePrincipalVisual, type SharePrincipalPresentation } from '@happier-dev/plugin-ui/components';
import type { ReviewRequestedReviewerInputV1 } from '@happier-dev/protocol/reviews/reviewHumanV1';

import { useSessionAccessDirectory } from '@/components/sessions/access/useSessionAccessDirectory';
import type { SessionAccessDirectoryTeamContext } from '@/components/sessions/access/useSessionAccessDirectory';
import type { SessionAccessGrantOperationModel } from '@/components/sessions/access/sessionAccessEditorTypes';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { ReviewPersonRequirementControl } from '../ReviewPersonRequirementControl';
import { SelectionList, createDefaultDynamicSectionCache, type SelectionListOption, type SelectionListSectionDescriptor } from '@/components/ui/selectionList';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';
import type { ReviewSubmitResult } from './ReviewSubmitPanel';

const NO_TEAMS: readonly SessionAccessDirectoryTeamContext[] = Object.freeze([]);
const ACCOUNTS_ONLY = Object.freeze(['account'] as const);
const NO_OPERATIONS: Readonly<Record<string, SessionAccessGrantOperationModel>> = Object.freeze({});

/** A person of the round; a Team or Project rule holds one it asks for, whatever this round's draft says. */
export type ReviewPeopleEditorReviewer = ReviewRequestedReviewerInputV1 & Readonly<{ requiredByPolicy?: true }>;

/**
 * Requested people are a round draft; saving never grants access to the Review. It has no heading of its own: it stands
 * under the People heading of the place that opens it. A Team's or a Project's rule picks its people here too: only
 * people, and each of them is required.
 */
export function ReviewPeopleEditor(props: Readonly<{
    scope: ServerAccountScope;
    initialReviewers: readonly ReviewPeopleEditorReviewer[];
    /** The people of a rule: Accounts only, with no choice between Required and Optional. */
    rule?: boolean;
    names: ReadonlyMap<string, string> | null;
    onSubmit: (reviewers: readonly ReviewRequestedReviewerInputV1[]) => Promise<ReviewSubmitResult>;
    onCancel: () => void;
}>): React.ReactElement {
    const rule = props.rule === true;
    const [draft, setDraft] = React.useState(() => [...props.initialReviewers]);
    const [query, setQuery] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [failure, setFailure] = React.useState<string | null>(null);
    const [chosen, setChosen] = React.useState<ReadonlyMap<string, SharePrincipalPresentation>>(() => new Map());
    const [dynamicSectionCache] = React.useState(createDefaultDynamicSectionCache);
    const directory = useSessionAccessDirectory({ scope: props.scope, availability: 'available', contextTeams: NO_TEAMS,
        operations: NO_OPERATIONS, revision: 0, enabled: true, principalKinds: rule ? ACCOUNTS_ONLY : undefined });
    const sections = React.useMemo((): readonly SelectionListSectionDescriptor[] => {
        const selected = new Set(draft.map(row => sharePrincipalKey(row.principal)));
        const current: SelectionListOption[] = draft.map(row => {
            const key = sharePrincipalKey(row.principal);
            const principal = chosen.get(key) ?? presentSharePrincipal({ ref: row.principal, name: props.names?.get(key), viewerAccountId: props.scope.accountId });
            return { id: `selected:${key}`, label: principal.displayName, testID: `review-people:selected:${key}`,
                icon: () => <SharePrincipalVisual host={SHARE_SHEET_HOST} principal={principal} testID={`review-people:visual:${key}`} />,
                // The Home keeps the people a rule asks for in the round, so nothing here offers to take them out.
                ...(row.requiredByPolicy ? { subtitle: t('reviewWalkthrough.requiredPeople.staysInReview') } : {
                // A name says who it is; only somebody without one needs what tells them apart.
                subtitle: chosen.has(key) || props.names?.has(key) ? undefined : principal.secondaryLabel,
                rightAccessoryOutsidePressable: true, rightAccessory: () => <View style={styles.actions}>
                    {rule ? null : <ReviewPersonRequirementControl testID={`review-people:required:${key}`} name={principal.displayName}
                        required={row.required} disabled={busy}
                        onChange={required => setDraft(current => current.map(item => sharePrincipalKey(item.principal) === key ? { ...item, required } : item))} />}
                    <TextLinkButton testID={`review-people:remove:${key}`} label={t('common.remove')} disabled={busy}
                        onPress={() => setDraft(current => current.filter(item => sharePrincipalKey(item.principal) !== key))} />
                </View> }) };
        });
        const result: SelectionListSectionDescriptor[] = [{ kind: 'static', id: 'requested', options: current }];
        for (const source of directory.sections) {
            result.push(buildDirectorySelectionSection({ loadingLabel: t('common.loading'),
                incompleteLabel: t('shareSheet.searchIncomplete'), source, id: `people:${source.kind}`,
                title: source.title, resolverKey: JSON.stringify([source.resolverKey, source.candidates.map(row => row.principal.key), [...selected], busy]),
                showSkeletonsOnFirstLoad: true, options: rows => rows.filter(row => !selected.has(row.principal.key)).map(row => ({
                    id: row.principal.key, label: row.principal.displayName, subtitle: row.principal.secondaryLabel,
                    testID: `review-people:candidate:${row.principal.key}`, disabled: busy,
                    icon: () => <SharePrincipalVisual host={SHARE_SHEET_HOST} principal={row.principal} testID={`review-people:visual:${row.principal.key}`} />,
                    onSelect: () => {
                        setChosen(current => new Map(current).set(row.principal.key, row.principal));
                        setDraft(current => current.some(item => sharePrincipalKey(item.principal) === row.principal.key)
                            ? current : [...current, { principal: row.principal.ref, required: true }]);
                    },
                })) }));
            if (source.status === 'error' || source.hasMore) result.push({ kind: 'static', id: `people-page:${source.kind}`, options: [{
                id: `more:${source.kind}`, label: source.status === 'error' ? t('common.retry')
                    : t(source.kind === 'account' ? 'shareSheet.browsePeople' : source.kind === 'team' ? 'shareSheet.browseTeams' : 'shareSheet.browseGroups'),
                loading: source.loadingMore, disabled: busy || source.loadingMore,
                onSelect: () => source.status === 'error' ? directory.retry(source.kind) : directory.loadMore(source.kind),
            }] });
        }
        // Only friends and Team members can be asked. With nobody to offer, say so and lead to connecting first.
        if (query.trim() === '' && draft.length === 0
            && directory.sections.every(source => source.status === 'idle' && !source.hasMore && source.candidates.length === 0)) {
            result.push({ kind: 'static', id: 'people-empty', options: [{ id: 'people-empty', label: t('shareSheet.noConnectedPeople'), disabled: true,
                content: <ShareConnectedPeoplePrompt host={SHARE_SHEET_HOST} testID="review-people:nobody" /> }] });
        }
        return result;
    }, [busy, chosen, directory, draft, props.names, props.scope.accountId, query, rule]);
    const submit = async () => {
        setBusy(true);
        setFailure(null);
        try {
            const result = await props.onSubmit(draft.map(({ principal, required }) => ({ principal, required })));
            if (!result.ok) setFailure(result.message);
        } finally { setBusy(false); }
    };
    return <View testID="review-people">
        <SelectionList testID="review-people:directory" currentUiContextCommandScope="review.people" surface="none"
            rootStep={{ id: 'review-people', inputPlaceholder: t(rule ? 'friends.peopleSearchPlaceholder' : 'shareSheet.addPlaceholder'), disableInputFilter: true, sections,
                emptyStateForQuery: typed => ({ label: t('shareSheet.noMatchingPeople', { query: typed }) }) }}
            inputValue={query} onChangeInputValue={setQuery} dynamicSectionCache={dynamicSectionCache}
            onSelect={() => {}} onRequestClose={props.onCancel} />
        {failure ? <SurfaceStateCard kind="error" size="line" title={failure} /> : null}
        <View style={styles.footer}>
            <RoundButton testID="review-people:cancel" title={t('common.cancel')} size="small" display="inverted" disabled={busy} onPress={props.onCancel} />
            <RoundButton testID="review-people:save" title={t('common.save')} size="small" loading={busy} disabled={busy}
                onPress={() => { void submit(); }} />
        </View>
    </View>;
}

const styles = StyleSheet.create(theme => ({
    actions: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8 },
    footer: { flexDirection: 'row', justifyContent: 'flex-end', alignItems: 'center', gap: theme.space.s16, padding: theme.space.s16 },
}));
