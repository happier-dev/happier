import * as React from 'react';
import { SharePrincipalVisual, type SharePrincipalPresentation } from '@happier-dev/plugin-ui/components';

import { projectSessionAccessPrincipal } from '@/components/sessions/access/projectSessionAccessEditorSnapshot';
import { useScopedSharingRead } from '@/components/sharing/sharePrincipalNames';
import { presentSharePrincipal, sharePrincipalKey } from '@/components/sharing/sharePrincipalPresentation';
import { SHARE_SHEET_HOST } from '@/components/sharing/shareSheetHost';
import { Item } from '@/components/ui/lists/Item';
import { ItemGroup } from '@/components/ui/lists/ItemGroup';
import { SectionActionButton } from '@/components/ui/lists/SectionActionButton';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { resolveSessionAccessPrincipals } from '@/sync/api/session/sessionAccessApi';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { ReviewPeopleEditor } from '../detail/ReviewPeopleEditor';
import type { ReviewSubmitResult } from '../detail/ReviewSubmitPanel';

type People = ReadonlyMap<string, SharePrincipalPresentation>;
const NO_PEOPLE: People = new Map();

/**
 * The people a Team or a Project names for every new Review. The Home decides who may see and change them; the caller
 * passes its answer. They are picked with the same editor as the people of one Review and saved as one list.
 */
export const ReviewRequiredPeopleSection = React.memo(function ReviewRequiredPeopleSection(props: Readonly<{
    testID: string;
    description: string;
    scope: ServerAccountScope;
    accountIds: readonly string[];
    /** False for someone who may read the list but not change it, and for an archived Team. */
    editable: boolean;
    /** The list can't be changed at this moment; an open draft stays. */
    disabled: boolean;
    onSave: (accountIds: readonly string[]) => Promise<ReviewSubmitResult>;
}>): React.ReactElement | null {
    const { accountIds, onSave, scope, testID } = props;
    const [editing, setEditing] = React.useState(false);
    const reading = useScopedSharingRead<People>(accountIds.length > 0 ? JSON.stringify(accountIds) : null, scope.serverId,
        async (readScope, signal, isCurrent) => new Map((await resolveSessionAccessPrincipals({ scope: readScope,
            subjects: accountIds.map(accountId => ({ kind: 'account', accountId })), availability: 'available', signal, isCurrent }))
            .map(principal => projectSessionAccessPrincipal(principal, { accountId: scope.accountId }))
            .map(person => [person.key, person])));
    // A changed list is read again; whoever was named already keeps their name meanwhile.
    const known = React.useRef<People>(NO_PEOPLE);
    if (reading.value) known.current = reading.value;
    const names = React.useMemo(() => new Map([...(reading.value ?? NO_PEOPLE)].map(([key, person]) => [key, person.displayName])), [reading.value]);
    const save = React.useCallback(async (reviewers: Parameters<React.ComponentProps<typeof ReviewPeopleEditor>['onSubmit']>[0]) => {
        const result = await onSave(reviewers.flatMap(({ principal }) => principal.kind === 'account' ? [principal.accountId] : []));
        if (result.ok) setEditing(false);
        return result;
    }, [onSave]);

    // Nobody named and nobody here to name them: there is nothing to say.
    if (accountIds.length === 0 && !props.editable) return null;
    const open = editing && props.editable;
    return (
        <ItemGroup
            testID={testID}
            title={t('reviewWalkthrough.requiredPeople.title')}
            description={props.description}
            action={props.editable && !open ? (
                <SectionActionButton
                    testID={`${testID}:change`}
                    icon={accountIds.length === 0 ? 'user-plus' : 'pencil-simple'}
                    title={t(accountIds.length === 0 ? 'reviewWalkthrough.requiredPeople.choose' : 'reviewWalkthrough.requiredPeople.change')}
                    disabled={props.disabled}
                    onPress={() => setEditing(true)}
                />
            ) : undefined}
        >
            {open ? (
                <ReviewPeopleEditor
                    rule
                    scope={scope}
                    names={names}
                    initialReviewers={accountIds.map(accountId => ({ principal: { kind: 'account', accountId }, required: true }))}
                    onSubmit={save}
                    onCancel={() => setEditing(false)}
                />
            ) : accountIds.length === 0 ? (
                <SurfaceStateCard testID={`${testID}:empty`} kind="empty" size="line" title={t('reviewWalkthrough.requiredPeople.empty')} />
            ) : accountIds.map(accountId => {
                const ref = { kind: 'account' as const, accountId };
                const key = sharePrincipalKey(ref);
                const read = known.current.get(key);
                const person = read ?? presentSharePrincipal({ ref, viewerAccountId: scope.accountId });
                // Only a finished read says that the Home doesn't know an active Account behind this person.
                const inactive = !read && reading.value !== null && !person.viewer;
                return (
                    <Item
                        key={accountId}
                        testID={`${testID}:person:${accountId}`}
                        icon={<SharePrincipalVisual host={SHARE_SHEET_HOST} principal={person} testID={`${testID}:visual:${accountId}`} />}
                        title={read || !reading.resolving ? person.displayName : ' '}
                        subtitle={inactive ? t('reviewWalkthrough.requiredPeople.inactive')
                            : read || !reading.resolving ? person.secondaryLabel : undefined}
                        subtitleLines={0}
                        mode="info"
                        showChevron={false}
                    />
                );
            })}
            {!open && reading.failure ? (
                <SurfaceStateCard testID={`${testID}:names-failed`} kind="error" size="line"
                    title={t('artifacts.browser.storageView.items.namesFailed')}
                    action={{ testID: `${testID}:names-retry`, label: t('common.retry'), onPress: reading.retry }} />
            ) : null}
        </ItemGroup>
    );
});
