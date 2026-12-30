import { isDeepStrictEqual } from 'node:util';
import { DiscussionSettingsV1Schema, DiscussionSettingsV1StoredSchema, type DiscussionSettingsV1,
    type DiscussionSettingsNegotiatedResponseV1 } from '@happier-dev/protocol/discussions/settings';
import { discussionParticipantCanAnswerV1 } from '@happier-dev/protocol/discussions/participants';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { prepareDiscussionMutationAccounts, resolveDiscussionContextInTx } from './access';
import { markDiscussionReadersChangedInTx } from './changes';
import { discussionFailure, discussionSuccess, type DiscussionResult } from './serviceTypes';

type SettingsActor = Readonly<{ actorAccountId: string; discussionId: string; authentication: SessionAccessAuthentication }>;

export function readDiscussionDefaultResponder(settings: unknown): DiscussionSettingsV1['defaultResponder'] {
    if (!settings || typeof settings !== 'object' || !('defaultResponder' in settings)) return undefined;
    const responder = DiscussionSettingsV1StoredSchema.shape.defaultResponder.safeParse(settings.defaultResponder);
    return responder.success ? responder.data : undefined;
}

/** Read operational settings for an already-admitted Discussion. */
export async function readDiscussionSettingsInTx(tx: Tx, discussionId: string): Promise<DiscussionResult<DiscussionSettingsNegotiatedResponseV1>> {
    const row = await tx.discussion.findUnique({ where: { id: discussionId }, select: { settingsV1: true } });
    if (!row) return discussionFailure('discussion_not_found');
    const settings = DiscussionSettingsV1StoredSchema.safeParse(row.settingsV1 ?? {});
    return settings.success ? discussionSuccess({ discussionId, settings: settings.data })
        : discussionFailure('discussion_content_unavailable');
}

/** Settings are operational facts, readable with live resource access without a content key. */
export async function getDiscussionSettings(input: SettingsActor): Promise<DiscussionResult<DiscussionSettingsNegotiatedResponseV1>> {
    return inReadSnapshot(async tx => {
        const context = await resolveDiscussionContextInTx(tx, { discussionId: input.discussionId,
            accountId: input.actorAccountId, authentication: input.authentication });
        if (!context) return discussionFailure('discussion_not_found');
        return readDiscussionSettingsInTx(tx, input.discussionId);
    });
}

/** Write operational overrides under the same parent/audience fence as management. */
export async function setDiscussionSettings(input: SettingsActor & Readonly<{ settings: DiscussionSettingsV1 }>): Promise<DiscussionResult<DiscussionSettingsNegotiatedResponseV1>> {
    const parsed = DiscussionSettingsV1Schema.safeParse(input.settings);
    if (!parsed.success) return discussionFailure('discussion_invalid_content');
    return inTx(async tx => {
        const context = await resolveDiscussionContextInTx(tx, { discussionId: input.discussionId,
            accountId: input.actorAccountId, authentication: input.authentication });
        if (!context) return discussionFailure('discussion_not_found');
        if (context.access.level !== 'owner' && context.access.level !== 'admin') return discussionFailure('discussion_manage_denied');
        const row = await tx.discussion.findUnique({ where: { id: input.discussionId }, select: { settingsV1: true } });
        if (!row) return discussionFailure('discussion_not_found');
        const { defaultResponder, coordination } = parsed.data;
        if (defaultResponder) {
            const participant = await tx.discussionParticipant.findFirst({
                where: { discussionId: input.discussionId, sessionId: defaultResponder.sessionId, removedAt: null, session: { archivedAt: null } },
                select: { answerPolicy: true },
            });
            if (!participant || !discussionParticipantCanAnswerV1(participant.answerPolicy)) {
                return discussionFailure('discussion_subject_ineligible');
            }
        }
        const previous = row.settingsV1 && typeof row.settingsV1 === 'object' && !Array.isArray(row.settingsV1)
            ? row.settingsV1 : null;
        const settingsV1 = {
            ...parsed.data,
            ...(defaultResponder === undefined && previous?.defaultResponder !== undefined ? { defaultResponder: previous.defaultResponder } : {}),
            ...(defaultResponder !== undefined && coordination === undefined && previous?.coordination !== undefined ? { coordination: previous.coordination } : {}),
        };
        const settings = DiscussionSettingsV1StoredSchema.safeParse(settingsV1);
        if (!settings.success) return discussionFailure('discussion_content_unavailable');
        if (!isDeepStrictEqual(row.settingsV1 ?? {}, settingsV1)) {
            await tx.discussion.update({ where: { id: input.discussionId }, data: { settingsV1 }, select: { id: true } });
            await markDiscussionReadersChangedInTx({ tx, discussionId: input.discussionId, settingsChanged: true });
        }
        return discussionSuccess({ discussionId: input.discussionId, settings: settings.data });
    }, { prepare: () => prepareDiscussionMutationAccounts(input) });
}
