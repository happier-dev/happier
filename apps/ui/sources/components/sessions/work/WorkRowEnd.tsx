import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';
import { joinHappierFacts } from '@happier-dev/plugin-ui/presentation';

import { isSessionReminderMenuItemId } from '@/components/reminders/laterMenu/handleSessionReminderMenuSelection';
import { useLaterMenu } from '@/components/reminders/laterMenu/useLaterMenu';
import { bindSessionMenuReminder } from '@/components/sessions/actions/sessionTriage';
import { IconButton } from '@/components/ui/buttons/IconButton';
import { Icon, type IconName } from '@/components/ui/icons/Icon';
import { DropdownMenu, type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { resolveSessionReminderPresentation } from '@/sync/domains/session/organization/attentionStanding';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { useStorage } from '@/sync/domains/state/storageStore';
import { t } from '@/text';

import { describeWorkStopScope, readSelectedWorkStopTarget } from './selectedWorkStop';
import type { WorkItem } from './workProjection';
import { useOptionalWorkSelection } from './workSelection';
import { describeWorkStopConsequence } from './workStopWords';
import { readWorkSessionActionTarget, useWorkStops } from './workStops';

/** Leads to the lead's own message field; absent where the row stands away from one. */
export const WriteToLeadContext = React.createContext<(() => void) | null>(null);

/** Saves what the helpers here are doing as Tasks; absent where that cannot be offered. */
export const SaveWorkAsTasksContext = React.createContext<(() => void) | null>(null);

export const FolderWorkRowActionsContext = React.createContext<Readonly<{
    leadRefusals?: ReadonlyMap<string, string>;
    leadNames?: ReadonlyMap<string, string>;
    /** One lead has them all: the page's head names it once. */
    oneLead?: boolean;
    onPutUnder?: (item: WorkItem) => void;
    onStop: (item: WorkItem) => void;
    onArchive: (item: WorkItem) => void;
    onMoveOut: (item: WorkItem) => void;
}> | null>(null);

/** "Reports to Nora's plan", for a Session of a folder that somebody outside it leads. */
export function useFolderLeadNote(item: WorkItem | undefined): string | null {
    const folderActions = React.useContext(FolderWorkRowActionsContext);
    if (!folderActions || !item?.folderSession || item.open.kind !== 'session') return null;
    const refusal = folderActions.leadRefusals?.get(item.open.sessionId) ?? null;
    const lead = folderActions.oneLead || !item.managerSessionId ? null
        : t('sessionWork.row.reportsTo', { lead: folderActions.leadNames?.get(item.managerSessionId) ?? t('common.unavailable') });
    return joinHappierFacts(lead, refusal) || null;
}

export type WorkRowAction = DropdownMenuItem & Readonly<{ onSelect: () => void }>;

type QuietReminderChoice = Readonly<Pick<ReturnType<typeof useLaterMenu>, 'item' | 'select'>>;

function WorkQuietReminder(props: Readonly<{
    session: NonNullable<ReturnType<typeof readWorkSessionActionTarget>>;
    serverId: string;
    expectedAccountId: string;
    onChoice: (choice: QuietReminderChoice) => void;
}>) {
    const { session, serverId, expectedAccountId, onChoice } = props;
    const standingKey = buildSessionOrganizationSessionKey(serverId, session.sessionId);
    const standingScope = React.useMemo(() => ({ sessionOrganizationAttentionStandingsBySessionKey: [standingKey] }), [standingKey]);
    const standing = useStorage(state => state.sessionOrganizationAttentionStandingsBySessionKey?.[standingKey], standingScope);
    const current = resolveSessionReminderPresentation(standing, Date.now());
    const { item, select } = useLaterMenu({
        wording: 'quiet', open: true, current,
        canSchedule: session.reminderAction.canSchedule,
        canClear: session.reminderAction.canClear && current !== null,
        bind: () => bindSessionMenuReminder(session, expectedAccountId),
    });
    React.useLayoutEffect(() => onChoice({ item, select }), [item, onChoice, select]);
    return null;
}

/**
 * The end of a Work row: "…" with everything that can be done to this one helper. What a Stop ends and what goes on stands under the entry itself, so there is no second question.
 */
export function WorkRowEnd(props: Readonly<{ item: WorkItem; name?: string; actions?: readonly WorkRowAction[]; onOpen?: () => void; /** The button's square, where a card says how large it stands. */ size?: number }>) {
    const { item } = props;
    const { theme } = useUnistyles();
    const name = props.name ?? item.title;
    const selection = useOptionalWorkSelection();
    const folderActions = React.useContext(FolderWorkRowActionsContext);
    const { lead, stop } = useWorkStops();
    const target = lead && readSelectedWorkStopTarget(item, lead);
    const writeToLead = React.useContext(WriteToLeadContext);
    const [open, setOpen] = React.useState(false);
    const [later, setLater] = React.useState<QuietReminderChoice | null>(null);
    const session = open && lead ? readWorkSessionActionTarget(lead, item) : null;
    const icon = (iconName: IconName) => <Icon name={iconName} size={18} color={theme.colors.text.primary} />;
    const putUnder = item.managerSessionId && item.folderSession?.canSend ? folderActions?.onPutUnder : undefined;
    const actions: WorkRowAction[] = [
        ...(putUnder ? [{
            id: 'put-under', testID: `session-work-put-under:${item.key}`,
            title: t('sessionWork.putUnder.title'), icon: icon('tree-structure'), onSelect: () => putUnder(item),
        }] : []),
        ...(props.onOpen ? [{ id: 'open', testID: `session-work-open:${item.key}`, title: t('common.open'), icon: icon('arrow-square-out'), onSelect: props.onOpen }] : []),
        // Its own message field stands in its chat, so nobody else gets what is written there.
        ...(props.onOpen && item.changeAddress && !item.settled ? [{
            id: 'write', testID: `session-work-write:${item.key}`, title: t('stepIn.write'), subtitle: t('stepIn.onlyThisGetsIt'),
            icon: icon('chat-circle-dots'), onSelect: props.onOpen,
        }] : []),
        ...(item.takesMessages === false && writeToLead ? [{
            id: 'write-lead', testID: `session-work-write-lead:${item.key}`, title: t('stepIn.writeToLead'), icon: icon('chat-circle-dots'),
            subtitle: t('stepIn.takesNoMessages', { name }), onSelect: writeToLead,
        }] : []),
        ...(selection && (!item.folderSession || item.folderSession.canSend) ? [{ id: 'select', testID: `session-work-select:${item.key}`, title: t('stepIn.select'), icon: icon('check-square'), onSelect: () => selection.toggle(item.key) }] : []),
    ];
    // What ends it stands last, away from what is pressed every day.
    const end: WorkRowAction[] = [...(props.actions ?? []), ...(target ? [{
        id: 'stop', icon: icon('stop'), testID: `session-work-stop:${item.key}`, title: t('stepIn.stop', { name }),
        subtitle: describeWorkStopConsequence(describeWorkStopScope(item)), onSelect: () => stop([target]),
    }] : []), ...(folderActions && item.folderSession ? [
        ...(item.folderSession.canStop ? [{
            id: 'stop', icon: icon('stop'), testID: `session-work-stop:${item.key}`,
            title: t('stepIn.stop', { name }), onSelect: () => folderActions.onStop(item),
        }] : []),
        ...(item.folderSession.canArchive ? [{
            id: 'archive', icon: icon('archive'), title: t('sessionInfo.archiveSession'), onSelect: () => folderActions.onArchive(item),
        }] : []),
        { id: 'move-out', icon: icon('folder'), title: t('sessionWork.folder.moveOut'), onSelect: () => folderActions.onMoveOut(item) },
    ] : [])].map(action => ({ ...action, category: 'charge' }));
    if (actions.length + end.length === 0) return null;
    return (<>
        {session && lead ? <WorkQuietReminder session={session} serverId={lead.serverId} expectedAccountId={lead.expectedAccountId} onChoice={setLater} /> : null}
        <DropdownMenu
            open={open}
            onOpenChange={next => {
                if (next) setLater(null);
                setOpen(next);
            }}
            matchTriggerWidth={false}
            separateCategories
            selectedId={null}
            items={[...actions, ...(session && later?.item ? [later.item] : []), ...end]}
            onSelect={id => {
                setOpen(false);
                if (isSessionReminderMenuItemId(id)) void later?.select(id);
                else [...actions, ...end].find(action => action.id === id)?.onSelect();
            }}
            trigger={({ toggle }) => <IconButton testID={`session-work-more:${item.key}`} iconName="dots-three" variant="plain" size={props.size}
                accessibilityLabel={t('common.moreActions')} onPress={toggle} />}
        />
    </>);
}
