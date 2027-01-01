import * as React from 'react';
import { Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { HappierBodyEdgeContext } from '@happier-dev/plugin-ui/presentation';

import { useRouter } from '@/components/appShell/workspace/destinationRoute';
import { RoundButton } from '@/components/ui/buttons/RoundButton';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { DropdownMenu } from '@/components/ui/forms/dropdown/DropdownMenu';
import { Icon, ICON_SIZE } from '@/components/ui/icons/Icon';
import { SurfaceStateCard } from '@/components/ui/surfaces/SurfaceStateCard';
import { Text, TextInput } from '@/components/ui/text/Text';
import { Typography } from '@/constants/Typography';
import { formatAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { useProfile, useWorkspaceRefs } from '@/sync/store/hooks';
import { createWorkspaceRefScopeFinder } from '@/sync/domains/workspaces/workspaceRefs';
import { t } from '@/text';

import { proposeLeaveKind } from './proposeLeaveKind';
import type { ReviewWalkRow } from './ReviewOneByOne';
import { useReviewLeaveKind, type ReviewLeaveKind } from './useReviewLeaveKind';

/** Where the reviewed code lies, as the finding itself says it. */
type ReviewedWorkspace = Readonly<{ serverId: string; machineId: string; rootPath: string }>;

/**
 * What stays as it is can stay so for good: the sentence goes into the Project's review instructions, and the next
 * reviewer reads it. `children` places the quiet link beside what stays, and the sentence under it.
 */
export function ReviewLeaveKindOffer(props: Readonly<{
    left: readonly ReviewWalkRow[];
    workspaceOf: (rowId: string) => ReviewedWorkspace | null;
    offline: boolean;
    children: (parts: ReviewLeaveKindParts) => React.ReactNode;
}>) {
    const { left, workspaceOf } = props;
    const router = useRouter();
    const refs = useWorkspaceRefs();
    const personName = useProfile(formatAccountDisplayName, ACCOUNT_NAME_KEYS) ?? undefined;
    const [chosen, setChosen] = React.useState<string | null>(null);
    const findProject = React.useMemo(() => createWorkspaceRefScopeFinder(refs), [refs]);
    const offers = left.flatMap(row => {
        const workspace = workspaceOf(row.rowId);
        const project = workspace ? findProject(workspace) : null;
        return project && !row.fixed && proposeLeaveKind(row.finding, personName) ? [{ row, project }] : [];
    });
    const opened = offers.find(({ row }) => row.rowId === chosen);
    const shown = opened ?? offers[0];
    const leave = useReviewLeaveKind({ workspaceRef: shown?.project ?? null, row: shown?.row ?? null, personName });
    return props.children(useLeaveKindParts({
        leave, open: opened !== undefined, offline: props.offline, onOpen: setChosen, onClose: () => setChosen(null),
        choices: offers.map(({ row }) => ({ rowId: row.rowId, title: row.finding.title })),
        onOpenContext: href => router.push(href),
    }));
}

const ACCOUNT_NAME_KEYS = ['id', 'name', 'username'] as const;

export type ReviewLeaveKindParts = Readonly<{
    /** The quiet link that ends the line about what stays. */
    link: React.ReactNode;
    /** The sentence, or how saving it ended. */
    sentence: React.ReactNode;
}>;

type ContextHref = Extract<ReviewLeaveKind, { offered: true }>['contextHref'];

export function useLeaveKindParts(props: Readonly<{
    leave: ReviewLeaveKind;
    open: boolean;
    offline: boolean;
    choices: readonly Readonly<{ rowId: string; title: string }>[];
    onOpen: (rowId: string) => void;
    onClose: () => void;
    onOpenContext: (href: ContextHref) => void;
}>): ReviewLeaveKindParts {
    const { leave, choices } = props;
    const [choosing, setChoosing] = React.useState(false);
    const usable = leave.offered || (leave.status === 'refused' && leave.contextHref !== undefined);
    if (choices.length === 0 || (!usable && !props.open && leave.status !== 'loading')) return NOTHING;
    const link = (onPress: () => void, expanded?: boolean) => <View>
        <TextLinkButton testID="review-one:leave-kind" size="meta" label={t('reviewOneByOne.leaveKind')} onPress={onPress} expanded={expanded}
            disabled={props.offline || leave.status === 'loading' || leave.status === 'saving'} />
    </View>;
    return {
        link: choices.length === 1 ? props.open ? null : link(() => props.onOpen(choices[0]!.rowId))
            : <DropdownMenu open={choosing} onOpenChange={setChoosing} search={false} matchTriggerWidth={false} popoverPhonePresentation="sheet" placement="top"
                items={choosing ? choices.map(({ rowId, title }) => ({ id: rowId, title, testID: `review-one:leave-kind:${rowId}` })) : NO_CHOICES}
                popoverAccessibilityLabel={t('reviewOneByOne.leaveKind')} onSelect={props.onOpen} trigger={({ open, toggle }) => link(toggle, open)} />,
        sentence: props.open ? <LeaveKindSentence leave={leave} offline={props.offline} onClose={props.onClose} onOpenContext={props.onOpenContext} /> : null,
    };
}

function LeaveKindSentence({ leave, ...props }: Readonly<{ leave: ReviewLeaveKind; offline: boolean; onClose: () => void; onOpenContext: (href: ContextHref) => void }>) {
    const { theme } = useUnistyles();
    if (leave.status === 'unavailable' || leave.status === 'loading') return null;
    const { contextHref } = leave;
    const openContext = contextHref ? { label: t('reviewOneByOne.openProjectContext'), testID: 'review-one:leave-kind-context', onPress: () => props.onOpenContext(contextHref) } : undefined;
    const refused = leave.status === 'refused' ? <HappierBodyEdgeContext.Provider value><SurfaceStateCard testID="review-one:leave-kind-refused" kind={leave.refusal.errorCode === 'approval_pending' ? 'unavailable' : 'warning'} size="line"
        accessibilitySemantics="status" title={refusalWords(leave.refusal.errorCode)} action={openContext} /></HappierBodyEdgeContext.Provider> : null;
    if (!leave.offered) return <View style={styles.outcome}>{refused}</View>;
    if (leave.status === 'saved') return <View style={styles.outcome}>
        <HappierBodyEdgeContext.Provider value><SurfaceStateCard testID="review-one:leave-kind-saved" kind="success" size="line" accessibilitySemantics="status" title={t('reviewOneByOne.leaveKindSaved')} action={openContext} /></HappierBodyEdgeContext.Provider>
    </View>;
    const saving = leave.status === 'saving';
    return <View testID="review-one:leave-kind-sentence" style={styles.box}>
        <TextInput testID="review-one:leave-kind-draft" multiline autoFocus value={leave.draft} editable={!saving}
            // One rule is one line of the instructions.
            onChangeText={saving ? undefined : text => leave.setDraft(text.replace(/[\r\n]+/g, ' '))} accessibilityLabel={t('reviewOneByOne.leaveKind')} style={styles.input} />
        {refused ? <View style={styles.refused}>{refused}</View> : null}
        <View style={styles.foot}>
            <Icon name={leave.layer === 'shared' ? 'users' : 'user-circle'} size={ICON_SIZE.sm} color={theme.colors.text.secondary} />
            <Text testID="review-one:leave-kind-readers" variant="meta" style={styles.readers}>{leave.layer === 'personal' ? t('reviewOneByOne.leaveKindForYou')
                : leave.teamName ? t('reviewOneByOne.leaveKindForTeam', { team: leave.teamName }) : t('reviewOneByOne.leaveKindForProject')}</Text>
            <RoundButton testID="review-one:leave-kind-cancel" size="small" display="ghost" title={t('common.cancel')} disabled={saving} onPress={props.onClose} />
            <RoundButton testID="review-one:leave-kind-save" size="small" display="secondary" title={t('common.save')} loading={saving}
                disabled={props.offline || leave.draft.trim() === ''} onPress={saving ? undefined : () => { void leave.save(); }} />
        </View>
    </View>;
}

/** Why it isn't in the instructions, in words. */
function refusalWords(errorCode: string): string {
    switch (errorCode) {
        case 'review_instructions_off': return t('reviewOneByOne.leaveKindOff');
        case 'review_instructions_source_audience_unavailable': return t('reviewOneByOne.leaveKindNotForEverybody');
        case 'approval_pending': return t('reviewOneByOne.leaveKindApproval');
        case 'version_mismatch': case 'source_conflict': case 'project_context_conflict': return t('contextPages.project.conflict');
        default: return t('contextPages.project.refused');
    }
}

const NOTHING: ReviewLeaveKindParts = { link: null, sentence: null };
const NO_CHOICES: readonly never[] = [];

const styles = StyleSheet.create(theme => ({
    // On the message's own text edge, like the sentence it follows.
    outcome: { width: '100%', marginTop: theme.space.s8, paddingHorizontal: theme.space.s14 },
    // The same paper as the message above it.
    box: { width: '100%', marginTop: theme.space.s12, borderRadius: theme.borderRadius.lg + 2, borderWidth: 1, borderColor: theme.colors.edge.default, overflow: 'hidden' },
    input: { ...Typography.variant('reading'), color: theme.colors.text.primary, minHeight: 42, paddingHorizontal: theme.space.s14, paddingVertical: theme.space.s10, ...(Platform.OS === 'web' ? { fieldSizing: 'content' } : null) },
    refused: { paddingHorizontal: theme.space.s14, paddingBottom: theme.space.s8 },
    foot: { flexDirection: 'row', alignItems: 'center', gap: theme.space.s8, paddingLeft: theme.space.s14, paddingRight: theme.space.s8, paddingVertical: theme.space.s8,
        borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: theme.colors.border.divider },
    readers: { flex: 1, minWidth: 0, color: theme.colors.text.secondary },
}));
