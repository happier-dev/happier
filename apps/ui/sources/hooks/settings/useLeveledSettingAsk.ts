import * as React from 'react';
import type { LeveledSettingDecisionV1, TeamMembershipV1 } from '@happier-dev/protocol/teams';
import type { LeveledSettingIdV1 } from '@happier-dev/protocol/teams/leveledSettingsV1';

import { useTeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { randomUUID } from '@/platform/randomUUID';
import { createDiscussionClient, type DiscussionClientFailure } from '@/sync/api/discussions/discussionActions';
import { resolveAccountDisplayName } from '@/sync/domains/account/formatAccountDisplayName';
import { areServerAccountScopesEqual, type ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { HomeDomainFailure } from '@/sync/ops/teams/teamActionClient';

type SettingLock = Pick<LeveledSettingDecisionV1<unknown>, 'source' | 'lock'>;

const selectedTeamContact = Symbol('selectedTeamContact');
type TeamSettingAskRecipient = Readonly<{
    [selectedTeamContact]: true;
    scope: ServerAccountScope;
    teamId: string;
    accountId: string;
    name: string;
    hint: string | null;
}>;

type LeveledSettingContact =
    | Readonly<{ kind: 'unavailable' }>
    | Readonly<{ kind: 'company'; organization: string; supportUrl?: string }>
    | Readonly<{ kind: 'team'; recipient: TeamSettingAskRecipient | null }>;

type LeveledSettingContactState = LeveledSettingContact
    | Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'failed'; failure: HomeDomainFailure; retry: () => Promise<void> }>;

type LeveledSettingContactInput = Readonly<{
    scope: ServerAccountScope | null;
    teamId: string | null;
    decision: SettingLock;
}>;

/** Resolve a contact from the complete owners-and-admins roster for the Team that supplied the lock. */
export function resolveWhoCanChangeLeveledSetting({
    scope, teamId, decision, roster,
}: LeveledSettingContactInput & Readonly<{ roster: readonly TeamMembershipV1[] }>): LeveledSettingContact {
    if (!decision.lock) return { kind: 'unavailable' };
    if (decision.source === 'policy') return { kind: 'company', ...decision.lock };
    if (decision.source !== 'team' || !scope || !teamId) return { kind: 'unavailable' };

    let owner: TeamMembershipV1 | undefined;
    let admin: TeamMembershipV1 | undefined;
    for (const member of roster) {
        if (member.teamId !== teamId || member.status !== 'active' || member.accountId === scope.accountId) continue;
        if (member.role === 'owner' && (!owner || member.accountId < owner.accountId)) owner = member;
        if (member.role === 'admin' && (!admin || member.accountId < admin.accountId)) admin = member;
    }
    const selected = owner ?? admin;
    if (!selected) return { kind: 'team', recipient: null };
    const { name, hint } = resolveAccountDisplayName({ profile: selected.account, accountId: selected.accountId });
    return { kind: 'team', recipient: { [selectedTeamContact]: true, scope, teamId, accountId: selected.accountId, name, hint } };
}

export function useWhoCanChangeLeveledSetting(
    input: LeveledSettingContactInput & Readonly<{ enabled: boolean }>,
): LeveledSettingContactState {
    const { scope, teamId, enabled, decision } = input;
    const serverId = scope?.serverId;
    const address = React.useMemo(() => serverId && teamId ? { serverId, teamId } : null, [serverId, teamId]);
    const needsRoster = enabled && address !== null && decision.source === 'team' && decision.lock !== null;
    const { status, error, rows, hasMore, loadMore, reload } = useTeamMembersRoster({
        scope, address, filter: 'owners_admins', enabled: needsRoster,
    });

    React.useEffect(() => {
        if (needsRoster && status === 'ready' && hasMore) void loadMore();
    }, [needsRoster, status, hasMore, rows, loadMore]);

    return React.useMemo(() => {
        if (!enabled) return { kind: 'unavailable' };
        if (needsRoster && error) return { kind: 'failed', failure: error, retry: reload };
        if (needsRoster && (status !== 'ready' || hasMore)) return { kind: 'loading' };
        return resolveWhoCanChangeLeveledSetting({ scope, teamId, decision, roster: rows });
    }, [enabled, needsRoster, error, reload, status, hasMore, scope, teamId, decision, rows]);
}

type AskInput = Readonly<{
    scope: ServerAccountScope;
    teamId: string;
    settingId: LeveledSettingIdV1;
    recipient: TeamSettingAskRecipient;
    /** Localized Discussion title supplied by the settings surface, plus the person's text. */
    message: Readonly<{ title: string; text: string }>;
}>;

type AskFailure = Readonly<{
    kind: 'failed';
    failure: DiscussionClientFailure;
    retry?: () => Promise<AskOutcome>;
}>;

type AskOutcome = AskFailure
    | Readonly<{ kind: 'approval_request_created'; artifactId: string; actionId: string }>
    | Readonly<{
        kind: 'sent';
        discussion: Readonly<{ serverId: string; discussionId: string }>;
        firstMessageId: string;
        settingId: LeveledSettingIdV1;
        teamId: string;
    }>;

/**
 * Start a normal Discussion with the selected contact. A retry repeats this
 * creation so the Discussion owner can recover a committed message and finish delivery.
 */
export async function askAboutLeveledSetting({
    scope, teamId, settingId, recipient, message,
}: AskInput): Promise<AskOutcome> {
    if (recipient.teamId !== teamId || !areServerAccountScopesEqual(recipient.scope, scope)) {
        return { kind: 'failed', failure: { kind: 'failed', errorCode: 'leveled_setting_ask_recipient_mismatch' } };
    }

    const client = createDiscussionClient({ scope, availability: 'available' });
    const request = {
        creationLocalId: randomUUID(),
        messageLocalId: randomUUID(),
        title: message.title,
        content: { v: 1, parts: [{ t: 'text', text: message.text }] },
        participants: [{ kind: 'account', accountId: recipient.accountId }],
    } as const satisfies Parameters<typeof client.create>[0];

    let attempt: Promise<AskOutcome> | undefined;
    function send(): Promise<AskOutcome> {
        attempt ??= client.create(request).then(outcome => {
            if (outcome.kind === 'failed') {
                attempt = undefined;
                return { kind: 'failed', failure: outcome, retry: send };
            }
            if (outcome.kind === 'approval_request_created') return outcome;
            return {
                kind: 'sent',
                teamId,
                settingId,
                discussion: { serverId: outcome.value.serverId, discussionId: outcome.value.discussion.id },
                firstMessageId: outcome.value.firstMessage.id,
            };
        }, error => {
            attempt = undefined;
            throw error;
        });
        return attempt;
    }
    return send();
}
