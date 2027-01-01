import {
    SESSION_WORK_EVENT_LOCAL_ID_PREFIX,
    SESSION_WORK_EVENT_SIDECAR_KEY,
    type SessionWorkEventV1,
} from '@happier-dev/protocol/sessions/messages/sessionWorkEventV1';
import { readSessionManagerSessionIdV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';
import { readSessionRolesV1 } from '@happier-dev/protocol/prompts/roles/sessionRolesSnapshot';

import { readSessionRelationRecord } from '@/components/sessions/work/reportSubtree';
import { randomUUID } from '@/platform/randomUUID';
import { persistSessionEventMessage } from '@/sync/api/session/sessionMessageInvocationApi';
import { captureActiveServerAccountScopeLifetime, selectActiveServerAccountScopeForServer } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionPresentationControl } from '@/sync/domains/session/listing/sessionListRenderableSessionProjection';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { storage } from '@/sync/domains/state/storage';
import { stepInTranslations } from '@/text/translations/stepInTranslations';
import { formatWithCachedDateTimeFormatter } from '@/utils/datetime/cachedIntlFormatters';
import { sessionNameInCrew } from '@/utils/sessions/sessionCrewNames';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { joinList } from '@/utils/text/joinList';

type SessionWorkEventInput = Pick<SessionWorkEventV1, 'kind' | 'helpers' | 'requestId' | 'requestCreatedAt'>;
type SessionWorkEventWords = Omit<SessionWorkEventInput, 'requestId' | 'requestCreatedAt'> & Readonly<{ atMs: number; answer?: string | null }>;

/** The one sentence of a line, in the words of one language. `who` is null for the person reading it. */
export function describeSessionWorkEvent(
    event: SessionWorkEventWords, who: string | null, words = stepInTranslations.en.event, locale?: string,
): string {
    const names = joinList(event.helpers.map(helper => helper.name), locale);
    const count = event.helpers.length;
    const time = () => formatWithCachedDateTimeFormatter(new Date(event.atMs), locale, { hour: 'numeric', minute: '2-digit' });
    switch (event.kind) {
        case 'stopped_all': return words.stoppedAll({ who, time: time() });
        case 'went_on_all': return count === 0 ? words.wentOnAll({ who }) : words.wentOnWithout({ names });
        case 'stopped': return words.stopped({ who, names });
        case 'went_on': return words.wentOn({ names, count });
        case 'paused': return words.paused({ names });
        case 'allowed': return words.allowed({ who, names });
        case 'wrote': return words.wrote({ who, names });
        case 'answered': return event.answer ? words.answeredWith({ who, names, answer: event.answer }) : words.answered({ who, names });
        case 'dismissed': return words.dismissed({ who, names });
        case 'saved_as_tasks': return words.savedAsTasks({ who });
        case 'lead_changed': return words.leadsSince({ names, time: time() });
    }
}

/**
 * Writes what the person just did with these helpers into the lead's chat. The press already counted: a line that
 * could not be written changes nothing about it. The same `key` never writes a second line.
 */
export function recordSessionWorkEvent(input: SessionWorkEventInput & Readonly<{
    lifetime: ServerAccountScopeLifetime; leadSessionId: string; key?: string;
}>): void {
    const { helpers, kind, leadSessionId, lifetime, requestId, requestCreatedAt } = input;
    const { scope } = lifetime;
    const event: SessionWorkEventV1 = { v: 1, kind, accountId: scope.accountId, helpers, ...(requestId ? { requestId } : {}),
        ...(requestId && requestCreatedAt !== undefined ? { requestCreatedAt } : {}) };
    const profile = storage.getState().profile;
    const name = profile.id === scope.accountId ? [profile.firstName, profile.lastName].filter(Boolean).join(' ') || profile.username : null;
    // Who leads is read long after the press, so its plain sentence leaves the time to the row.
    const message = kind === 'lead_changed' ? `${joinList(helpers.map(helper => helper.name), 'en')} leads from now on`
        : describeSessionWorkEvent({ ...event, atMs: Date.now() }, name || 'Somebody', undefined, 'en');
    fireAndForget(persistSessionEventMessage({
        scope, sessionId: leadSessionId, isCurrent: lifetime.isCurrent,
        localId: `${SESSION_WORK_EVENT_LOCAL_ID_PREFIX}${input.key ?? randomUUID()}`,
        data: { type: 'message', message, [SESSION_WORK_EVENT_SIDECAR_KEY]: event },
    }), { tag: 'recordSessionWorkEvent' });
}

/**
 * The same from the helper's own chat, or anywhere else that knows only the helper. Nothing for a Session without a
 * lead, and never an error for the press before it.
 */
export function recordHelperWorkEvent(input: Pick<SessionWorkEventInput, 'kind' | 'requestId' | 'requestCreatedAt'> & Readonly<{
    sessionId: string;
}> & (Readonly<{ lifetime: ServerAccountScopeLifetime }> | Readonly<{ serverId?: string | null }>)): void {
    fireAndForget((async () => {
        const lifetime = 'lifetime' in input ? input.lifetime : captureActiveServerAccountScopeLifetime();
        if (!lifetime || ('serverId' in input && input.serverId && !selectActiveServerAccountScopeForServer(lifetime.scope, input.serverId))) return;
        const { accountId, serverId } = lifetime.scope;
        const state = storage.getState();
        const read = (id: string) => {
            const record = readSessionRelationRecord(state.sessions, id, serverId, state.sessionListRowsByServerId);
            return record ? readSessionPresentationControl(record) : null;
        };
        const session = read(input.sessionId);
        const leadSessionId = session && readSessionManagerSessionIdV1(session);
        if (!leadSessionId) return;
        recordSessionWorkEvent({
            lifetime, leadSessionId, kind: input.kind, requestId: input.requestId, requestCreatedAt: input.requestCreatedAt,
            helpers: [{ name: sessionNameInCrew(session, readSessionRolesV1(readSessionOwnerMetadataView(session)), serverId), sessionId: input.sessionId }],
            // Several messages to one helper while its lead stands at the same turn are one line in the lead's chat.
            key: input.requestId ? `${input.kind}:${input.sessionId}:${input.requestId}:${input.requestCreatedAt ?? ''}`
                : input.kind === 'wrote' ? `wrote:${accountId}:${input.sessionId}:${read(leadSessionId)?.latestTurnId ?? 'none'}` : undefined,
        });
    })(), { tag: 'recordHelperWorkEvent' });
}
