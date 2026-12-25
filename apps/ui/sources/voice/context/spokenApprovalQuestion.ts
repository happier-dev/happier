import { ActionIdSchema, isScmActionIdV1 } from '@happier-dev/protocol/actions/actionIds';
import { readScmApprovalRepository } from '@happier-dev/protocol/actions/actionApprovalPresentation';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { approvalArtifactBodyMatchesHeaderV1 } from '@happier-dev/protocol/approvals/approvalArtifactHeaderV1';
import { isHistoricalPublishApprovalRequestV2 } from '@happier-dev/protocol/approvals/approvalRequestV1';

import { readActionApprovalSubject } from '@/components/approvals/actionApprovalPresentation';
import {
    isUnnamedApprovalReference, isValueNamedBySummary, nameApprovalReferenceLabel, presentRequestFields, readRequestHomeAlias,
    readableApprovalReferenceText, toSharedFieldRow, type ApprovalReference, type ApprovalValueSource,
} from '@/components/approvals/approvalFieldRows';
import { resolveApprovalRequestApproveAdmission } from '@/components/approvals/approvalFieldValues';
import { readApprovalReferenceForConfirmation } from '@/components/approvals/approvalReferenceReading';
import { presentPluginInstallApprovalRows } from '@/components/approvals/pluginInstallApprovalFacts';
import { readApprovalArtifactTitleInput, resolveApprovalRequestTitle } from '@/components/approvals/resolveApprovalRequestTitle';
import type { VoiceSettings } from '@/sync/domains/settings/voiceSettings';
import { captureLazyActionAccountContext, type LazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { t } from '@/text';
import { REDACTED_PATH_TOKEN, redactVoicePathLikeString } from '@/voice/shared/redactVoicePathLikeData';

import type { SpokenApprovalQuestion } from '@/voice/visual/voiceWaitingRequest';

import { voiceHooks } from './voiceHooks';

/** Names that say what somebody works on; every other name says what they have. */
const CONTENT_NAMES: ReadonlySet<ApprovalReference['kind']> = new Set(['session', 'artifact', 'skill', 'discussion', 'reviewComment']);

const inSentences = (parts: readonly string[]) => parts.map(part => /[.!?…。！？]$/.test(part) ? part : `${part}.`).join(' ');

function readOwnWords(input: unknown): ReadonlySet<string> {
    const words = new Set<string>();
    JSON.stringify(input, (_key, value: unknown) => {
        if (value !== null && typeof value !== 'object') words.add(String(value).trim().toLowerCase());
        return value;
    });
    return words;
}

/**
 * The question Voice reads out before a spoken yes: the title and the facts of the request's own approval card. What
 * the person does not share with Voice stays out, and the question says that it is on the screen. The short question is
 * the title alone, with what happens, where and what is lost; when that may not be said in full, there is none.
 */
export async function readSpokenApprovalQuestion({ artifactId, account, input, prefs }: Readonly<{
    artifactId: string;
    account: LazyActionAccountContext;
    /** What Voice itself asked for. It knows these words already. */
    input: unknown;
    prefs: VoiceSettings['privacy'];
}>): Promise<SpokenApprovalQuestion> {
    const { serverId } = account;
    const onScreen = { full: t('voiceSurface.approvalDetailsOnScreen'), short: null };
    const artifact = await account.fetchArtifact(artifactId, { prepareRecipientKeys: false });
    const parsed = typeof artifact?.body === 'string' ? approvalArtifactBodyMatchesHeaderV1(artifact.header ?? {}, artifact.body) : null;
    if (!artifact || parsed?.family !== 'built_in' || isHistoricalPublishApprovalRequestV2(parsed.request)) return onScreen;
    const { request } = parsed;
    // A stored request can hold an Action that no longer exists.
    const known = ActionIdSchema.safeParse(request.actionId);
    if (!known.success) return onScreen;
    const actionId = known.data;
    const sharesNames = prefs.shareSessionSummary && prefs.shareDeviceInventory;
    const ownWords = readOwnWords(input);
    let withheld = false;

    const nameOf = async ({ reference, plainUnavailable, referenceText }: Omit<ApprovalValueSource, 'serverId' | 'exactRead'>): Promise<string | null> => {
        if (reference.kind === 'setting') return (await readApprovalReferenceForConfirmation(reference, account)).text;
        if (!(CONTENT_NAMES.has(reference.kind) ? prefs.shareSessionSummary : prefs.shareDeviceInventory)) return null;
        if (reference.kind === 'session') {
            const name = voiceHooks.readSessionName({ sessionId: reference.id, serverId: reference.serverId ?? serverId });
            return name === t('voicePresence.sessionWatch.unnamed') ? null : name;
        }
        const reading = await readApprovalReferenceForConfirmation(reference, account);
        return reading.resolving || !plainUnavailable && isUnnamedApprovalReference(reference, reading) ? null
            : readableApprovalReferenceText(reference, reading, referenceText);
    };
    /** The text without what may not be said, or nothing when that is all of it. */
    const sayable = (text: string | null): string | null => {
        const said = text === null || prefs.shareFilePaths ? text : redactVoicePathLikeString(text).replaceAll(REDACTED_PATH_TOKEN, '…');
        if (said !== text || said === null) withheld = true;
        return said?.replaceAll('…', '').trim() ? said : null;
    };
    const sayValue = async (value: string, stored: string, source: ApprovalValueSource | undefined) => sayable(source ? await nameOf(source)
        // The App's own word for a choice, or what Voice asked for. Anything else was read from a computer.
        : sharesNames || value !== stored || ownWords.has(value.trim().toLowerCase()) ? value : null);

    const titleInput = readApprovalArtifactTitleInput(artifact, parsed);
    const subject = readActionApprovalSubject({ ...titleInput, actionId });
    const subjectName = subject ? await nameOf({ reference: subject }) : null;
    if (subject && subjectName === null) withheld = true;
    // A title may be written from any name in the request. Without both shares it is the Action and what it acts on.
    // A Git request is asked in its own sentence, which says where it goes and what is lost. The Action's name says neither.
    const counted = prefs.shareFilePaths || !isScmActionIdV1(actionId) ? null
        : getActionSpec(actionId).approvalPresentation?.summary?.(request.actionArgs, { withoutFileNames: true, scmRepository: readScmApprovalRepository(request.preview) ?? undefined });
    const asked = counted ?? request.summary;
    if (asked !== request.summary) withheld = true;
    const sentence = sharesNames && isScmActionIdV1(actionId) ? sayable(asked) : null;
    const named = resolveApprovalRequestTitle({ ...(sharesNames ? titleInput : { storedTitle: null, actionId }), serverId, subject: subjectName }).title;
    const title = sentence ?? sayable(named)
        ?? t('approvals.untitled');
    const saysWhat = sentence !== null ? sentence === asked : !isScmActionIdV1(actionId) && title === named && (subject ? subjectName !== null : sharesNames);

    const facts: string[] = [];
    const fields = presentRequestFields(resolveApprovalRequestApproveAdmission(request).presentation, request, serverId, account.accountLifetime.scope);
    const homeAlias = readRequestHomeAlias(request, serverId);
    for (const field of presentPluginInstallApprovalRows(fields.rows)) {
        if (field.kind === 'value' && field.technical) continue;
        const row = toSharedFieldRow(field, serverId, false, actionId, undefined, homeAlias);
        if (row.kind === 'value') {
            const value = await sayValue(row.value, field.kind === 'value' ? field.value : '', row.source);
            if (value !== null && !isValueNamedBySummary(title, value)) facts.push(`${nameApprovalReferenceLabel(row.label, row.source?.reference)}: ${value}`);
        } else if (row.kind === 'entries') {
            // The lists of a Git request are its files.
            if (counted) continue;
            const said: string[] = [];
            for (const entry of row.entries) {
                const value = entry.value === null ? null : await sayValue(entry.value, entry.value, entry.source);
                if (value !== null) said.push(`${nameApprovalReferenceLabel(entry.label, entry.source?.reference)} ${value}`);
            }
            if (said.length) facts.push(`${row.label}: ${said.join(', ')}`);
        } else if (row.kind === 'answers') {
            for (const { question, values } of row.answers) {
                const value = await sayValue(values.join(', '), '', undefined);
                const asked = sayable(question);
                if (value !== null) facts.push(asked === null ? value : `${asked}: ${value}`);
            }
        } else withheld = true;
    }
    return { full: inSentences([title, ...facts, ...(withheld ? [t('voiceSurface.approvalDetailsOnScreen')] : [])]),
        short: saysWhat ? inSentences([title]) : null };
}

/** The short question of an open request by its id. Null when it may not be said in full. */
export async function readShortApprovalQuestion(artifactId: string, serverId: string, prefs: VoiceSettings['privacy']): Promise<string | null> {
    try {
        const account = await captureLazyActionAccountContext(serverId);
        try {
            return (await readSpokenApprovalQuestion({ artifactId, account, input: null, prefs })).short;
        } finally {
            account.dispose();
        }
    } catch {
        // The answer to the request does not depend on its name.
        return null;
    }
}
