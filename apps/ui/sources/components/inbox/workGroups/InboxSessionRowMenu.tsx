import * as React from 'react';
import { useUnistyles } from 'react-native-unistyles';

import { type DropdownMenuItem } from '@/components/ui/forms/dropdown/DropdownMenu';
import { InboxRowMenu } from '../InboxRowMenu';
import { Icon } from '@/components/ui/icons/Icon';
import { isSessionReminderMenuItemId } from '@/components/reminders/laterMenu/handleSessionReminderMenuSelection';
import { useLaterMenu } from '@/components/reminders/laterMenu/useLaterMenu';
import { inboxSessionLaterChoices } from '../inboxLaterChoices';
import { askAboutQuestions } from '../questions/askAboutQuestions';
import type { QuestionSetMember } from '@/components/tools/renderers/workflow/questionSet';
import type { InboxModel } from '@/hooks/inbox/useInboxModel';
import { resolveSessionReminderPresentation } from '@/sync/domains/session/organization/attentionStanding';
import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';
import { useStorage } from '@/sync/domains/state/storageStore';
import { readSessionPresentationControl, type SessionPresentationRecord,
    type SessionListPresentationSource } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { t } from '@/text';

const INBOX_SETTLE_MENU_ID = 'inbox.settle';
const INBOX_ASK_SOMEBODY_MENU_ID = 'inbox.askSomebody';
const EMPTY_MENU_ITEMS: DropdownMenuItem[] = [];

/**
 * The Inbox Session row's Later and Settle entries use the model's attention writer; Ask somebody… takes the row's open questions.
 */
export const InboxSessionRowMenu = React.memo(function InboxSessionRowMenu(props: Readonly<{
    session: SessionPresentationRecord;
    presentationSource?: SessionListPresentationSource;
    settle?: InboxModel['settle'];
    setReminder: InboxModel['setReminder'];
    /** The row's open questions, read when the menu opens. */
    readQuestions?: () => readonly QuestionSetMember[];
}>) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const standingKey = buildSessionOrganizationSessionKey(props.presentationSource?.serverId ?? props.session.serverId ?? '', props.session.id);
    const standingScope = React.useMemo(
        () => ({ sessionOrganizationAttentionStandingsBySessionKey: [standingKey] as const }),
        [standingKey],
    );
    const standing = useStorage(
        (state) => state.sessionOrganizationAttentionStandingsBySessionKey?.[standingKey],
        standingScope,
    );
    const { session, settle, setReminder, readQuestions } = props;
    const readControlSession = React.useCallback(() => readSessionPresentationControl({ record: session,
        serverId: props.presentationSource?.serverId ?? session.serverId,
        baseSession: props.presentationSource?.baseSession }), [session, props.presentationSource]);
    const current = open ? resolveSessionReminderPresentation(standing, Date.now()) : null;
    const { item: later, select } = useLaterMenu({
        ...inboxSessionLaterChoices(current, readControlSession, setReminder), open, iconColor: theme.colors.text.secondary,
    });

    const items = React.useMemo<DropdownMenuItem[]>(() => open ? [
        ...(readQuestions?.().length ? [{
            id: INBOX_ASK_SOMEBODY_MENU_ID,
            title: t('askSomebody.open'),
            icon: <Icon name="users" size={16} color={theme.colors.text.secondary} />,
        }] : []),
        ...(later ? [later] : []),
        ...(settle ? [{
            id: INBOX_SETTLE_MENU_ID,
            title: t('inbox.work.rows.settle'),
            icon: <Icon name="check-circle" size={16} color={theme.colors.text.secondary} />,
        }] : []),
    ] : EMPTY_MENU_ITEMS, [open, later, readQuestions, settle, theme.colors.text.secondary]);

    const onSelect = React.useCallback((itemId: string) => {
        if (itemId === INBOX_SETTLE_MENU_ID) void settle?.(readControlSession());
        else if (itemId === INBOX_ASK_SOMEBODY_MENU_ID) askAboutQuestions(readQuestions?.() ?? []);
        else if (isSessionReminderMenuItemId(itemId)) void select(itemId);
    }, [readControlSession, readQuestions, select, settle]);

    return <InboxRowMenu testID={`inbox.row_menu.${session.id}`} open={open} onOpenChange={setOpen} items={items} onSelect={onSelect} />;
});
