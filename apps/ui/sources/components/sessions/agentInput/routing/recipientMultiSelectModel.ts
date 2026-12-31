import type * as React from 'react';

/** Controlled data for the shared Send to chip; inventories and persistence stay caller-owned. */
export type RecipientMultiSelectTarget<T> = Readonly<{
    id: string;
    label: string;
    recipient: T;
    /** One quiet line under the name (a session's agent and Machine). */
    subtitle?: string;
    /** The recipient's mark in the row's leading slot (an agent mark). */
    icon?: React.ReactNode;
    /** An agent: listed under who answers when the model carries `answers`. */
    agent?: true;
    /** Shown in its place but not to be chosen now; `subtitle` says why. */
    disabled?: true;
}>;
/** A recipient the composer cannot reach, listed after the others with why (bulk compose skips). */
export type RecipientMultiSelectSkipped = Readonly<{ id: string; label: string; reason: string; icon?: React.ReactNode }>;
export type RecipientMultiSelectModel<T> = Readonly<{
    targets: readonly RecipientMultiSelectTarget<T>[];
    skipped?: readonly RecipientMultiSelectSkipped[];
    /** Replaces the names on the chip when a count reads better ("To: 6 sessions · 1 skipped"). */
    summaryLabel?: string;
    /** Who is named, without the chip's "To:", for other lines that name them. */
    summaryNames?: string;
    /** Who else reads it, after the summary ("now or added later"). */
    summaryAudience?: string;
    /** A quiet fact after the summary ("1 skipped"), read in tertiary ink beside the count. */
    summaryDetail?: string;
    /** The detail is a sentence the person has to read before sending: it wraps instead of being cut off. */
    summaryWraps?: true;
    selectedIds: readonly string[];
    /** What the open list ticks, when that is more than the explicit choice (an inherited default, Nobody). */
    checkedIds?: readonly string[];
    /** Present where agents can be asked or left out: they get their own group, ending in Nobody. */
    answers?: Readonly<{ onNobody(): void }>;
    /** Present where a message that names nobody goes to everybody here: its own row, first, which clears the choice. */
    everyone?: Readonly<{ checked: boolean; disabled?: true }>;
    /** Opens the page's own invitation: the last row under who answers while no agent is here. */
    onInviteAgent?(): void;
    selectedRecipients: readonly T[];
    removedRecipients: readonly T[];
    toggle(id: string): void;
    clear(): void;
}>;

export const RECIPIENT_EVERYONE_ID = 'everyone';
/** The "Nobody" row under who answers. */
export const RECIPIENT_NOBODY_ID = 'nobody';
export const RECIPIENT_INVITE_ID = 'invite-agent';

/** What the open list ticks. Where no agent can answer, nobody does, whoever else is named. */
export function readRecipientCheckedIds(model: RecipientMultiSelectModel<unknown>): ReadonlySet<string> {
    const checked = new Set(model.checkedIds ?? model.selectedIds);
    if (model.everyone?.checked) checked.add(RECIPIENT_EVERYONE_ID);
    if (model.answers && !model.targets.some((target) => target.agent && !target.disabled)) checked.add(RECIPIENT_NOBODY_ID);
    return checked;
}

export function buildRecipientMultiSelectModel<T>(input: Readonly<{
    targets: readonly RecipientMultiSelectTarget<T>[];
    recipients: readonly T[];
    key(recipient: T): string;
    onChange(recipients: readonly T[]): void;
}>): RecipientMultiSelectModel<T> {
    const recipientKeys: string[] = new Array(input.recipients.length);
    const selected = new Set<string>();
    for (let i = 0; i < input.recipients.length; i += 1) {
        const k = input.key(input.recipients[i]!);
        recipientKeys[i] = k;
        selected.add(k);
    }
    const admitted = new Set<string>();
    const selectedIds: string[] = [];
    const targetById = new Map<string, Readonly<{ target: RecipientMultiSelectTarget<T>; key: string }>>();
    for (let i = 0; i < input.targets.length; i += 1) {
        const target = input.targets[i]!;
        const k = input.key(target.recipient);
        admitted.add(k);
        if (selected.has(k)) selectedIds.push(target.id);
        if (!targetById.has(target.id)) {
            targetById.set(target.id, { target, key: k });
        }
    }
    const selectedRecipients: T[] = [];
    const selectedRecipientKeys: string[] = [];
    const removedRecipients: T[] = [];
    for (let i = 0; i < input.recipients.length; i += 1) {
        const recipient = input.recipients[i]!;
        const k = recipientKeys[i]!;
        if (admitted.has(k)) {
            selectedRecipients.push(recipient);
            selectedRecipientKeys.push(k);
        } else {
            removedRecipients.push(recipient);
        }
    }
    return {
        targets: input.targets,
        selectedIds,
        selectedRecipients,
        removedRecipients,
        toggle(id) {
            const entry = targetById.get(id);
            if (!entry || entry.target.disabled) return;
            const targetKey = entry.key;
            if (selected.has(targetKey)) {
                const next: T[] = [];
                for (let i = 0; i < selectedRecipients.length; i += 1) {
                    if (selectedRecipientKeys[i] !== targetKey) {
                        next.push(selectedRecipients[i]!);
                    }
                }
                input.onChange(next);
            } else {
                input.onChange([...selectedRecipients, entry.target.recipient]);
            }
        },
        clear: () => input.onChange([]),
    };
}
