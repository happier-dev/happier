import { isDeepStrictEqual } from 'node:util';
import { DiscussionSettingsReadV1Schema, DiscussionSettingsV1StoredSchema, type DiscussionSettingsV1, type DiscussionSettingsReadV1,
    type DiscussionSettingsNegotiatedResponseV1 } from '@happier-dev/protocol/discussions/settings';
import { DiscussionModelParticipantRefV1Schema, discussionParticipantCanAnswerV1 } from '@happier-dev/protocol/discussions/participants';
import type { SessionAccessAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { inReadSnapshot, inTx, type Tx } from '@/storage/inTx';
import { prepareDiscussionMutationAccounts, resolveDiscussionContextInTx } from './access';
import { markDiscussionReadersChangedInTx } from './changes';
import { discussionFailure, discussionSuccess, type DiscussionResult } from './serviceTypes';

type SettingsActor = Readonly<{ actorAccountId: string; discussionId: string; authentication: SessionAccessAuthentication }>;

function readStoredResponderSlot(settings: object) {
    if (!('defaultResponderSlot' in settings)) return undefined;
    const slot = DiscussionModelParticipantRefV1Schema.safeParse(settings.defaultResponderSlot);
    return slot.success ? slot.data : undefined;
}

export function readDiscussionDefaultResponder(settings: unknown): DiscussionSettingsReadV1['defaultResponder'] {
    if (!settings || typeof settings !== 'object') return undefined;
    if ('defaultResponder' in settings) {
        const responder = DiscussionSettingsV1StoredSchema.shape.defaultResponder.safeParse(settings.defaultResponder);
        if (responder.success && responder.data !== undefined) return responder.data;
    }
    return readStoredResponderSlot(settings);
}

function projectStoredSettings(settings: DiscussionSettingsV1, raw: unknown): DiscussionSettingsReadV1 {
    const defaultResponder = readDiscussionDefaultResponder(raw);
    return defaultResponder === undefined ? settings : { ...settings, defaultResponder };
}

/** Read operational settings for an already-admitted Discussion. */
export async function readDiscussionSettingsInTx(tx: Tx, discussionId: string): Promise<DiscussionResult<DiscussionSettingsNegotiatedResponseV1>> {
    const row = await tx.discussion.findUnique({ where: { id: discussionId }, select: { settingsV1: true } });
    if (!row) return discussionFailure('discussion_not_found');
    const settings = DiscussionSettingsV1StoredSchema.safeParse(row.settingsV1 ?? {});
    return settings.success ? discussionSuccess({ discussionId, settings: projectStoredSettings(settings.data, row.settingsV1) })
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
export async function setDiscussionSettings(input: SettingsActor & Readonly<{ settings: DiscussionSettingsReadV1 }>): Promise<DiscussionResult<DiscussionSettingsNegotiatedResponseV1>> {
    const parsed = DiscussionSettingsReadV1Schema.safeParse(input.settings);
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
                where: { discussionId: input.discussionId, removedAt: null,
                    ...(defaultResponder.kind === 'model' ? { participantSlotId: defaultResponder.participantSlotId,
                        OR: [{ sessionId: null }, { session: { archivedAt: null } }] }
                        : { sessionId: defaultResponder.sessionId, session: { archivedAt: null } }) },
                select: { answerPolicy: true, modelLaunch: true },
            });
            if (!participant || !discussionParticipantCanAnswerV1(participant.answerPolicy)
                || (defaultResponder.kind === 'model' && participant.modelLaunch == null)) {
                return discussionFailure('discussion_subject_ineligible');
            }
        }
        // Keep the slot in a sibling key so the pinned Home's stored reader can ignore it.
        const settings: DiscussionSettingsV1 & { defaultResponderSlot?: ReturnType<typeof readStoredResponderSlot> } = {
            ...(coordination !== undefined ? { coordination } : {}),
            ...(defaultResponder?.kind === 'model' ? { defaultResponderSlot: defaultResponder }
                : defaultResponder !== undefined ? { defaultResponder } : {}),
        };
        if (defaultResponder === undefined) {
            const previous = readDiscussionDefaultResponder(row.settingsV1);
            if (previous?.kind === 'model') settings.defaultResponderSlot = previous;
            else if (previous !== undefined) settings.defaultResponder = previous;
        }
        if (coordination === undefined && defaultResponder !== undefined) {
            const previous = DiscussionSettingsV1StoredSchema.safeParse(row.settingsV1 ?? {});
            if (!previous.success) return discussionFailure('discussion_content_unavailable');
            if (previous.data.coordination !== undefined) settings.coordination = previous.data.coordination;
        }
        if (!isDeepStrictEqual(row.settingsV1 ?? {}, settings)) {
            await tx.discussion.update({ where: { id: input.discussionId }, data: { settingsV1: settings }, select: { id: true } });
            await markDiscussionReadersChangedInTx({ tx, discussionId: input.discussionId, settingsChanged: true });
        }
        const { defaultResponderSlot: _storedSlot, ...legacySettings } = settings;
        return discussionSuccess({ discussionId: input.discussionId, settings: projectStoredSettings(legacySettings, settings) });
    }, { prepare: () => prepareDiscussionMutationAccounts(input) });
}
