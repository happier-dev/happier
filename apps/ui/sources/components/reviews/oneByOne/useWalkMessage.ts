import * as React from 'react';

import { readServerAccountScopeOwnerLifetime, type ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

import type { ReviewWalkMessage, ReviewWalkRow } from './ReviewOneByOne';

type Prepared = Readonly<{
    key: string;
    rowIds: readonly string[];
    message: ReviewWalkMessage | null;
    rows: readonly ReviewWalkRow[];
}>;
type WalkDraft = Readonly<{ added: string; prepared: Prepared }>;

// A reader can unmount while its Account stays current. Retain the draft there without retaining the reader's Actions.
const retained = new WeakMap<ServerAccountScopeLifetime, Map<string, WalkDraft>>();

export function readRetainedWalkMessage(lifetime?: ServerAccountScopeLifetime | null, key?: string): WalkDraft | undefined {
    if (key !== undefined && lifetime?.isCurrent()) return retained.get(readServerAccountScopeOwnerLifetime(lifetime))?.get(key);
}

export function clearRetainedWalkMessage(lifetime?: ServerAccountScopeLifetime | null, key?: string): void {
    if (key !== undefined && lifetime) retained.get(readServerAccountScopeOwnerLifetime(lifetime))?.delete(key);
}

/** The message for exactly the chosen findings: prepared once per set, and what the person added kept with it. */
export function useWalkMessage(props: Readonly<{
    rows: readonly ReviewWalkRow[]; acceptedRowIds: readonly string[]; sendBlocked: boolean;
    prepare: (rowIds: readonly string[]) => Promise<ReviewWalkMessage | null>;
    send: (destination: 'start' | 'elsewhere', rowIds: readonly string[], text: string, preview?: ReviewWalkMessage['preview']) => Promise<boolean>;
    draftLifetime?: ServerAccountScopeLifetime | null;
    draftKey?: string;
}>, wanted: boolean, draft?: WalkDraft) {
    const { rows, acceptedRowIds, prepare, sendBlocked, draftLifetime, draftKey } = props;
    const key = JSON.stringify(acceptedRowIds);
    const asked = React.useRef<{ key: string } | null>(null);
    const [prepared, setPrepared] = React.useState<Prepared | null>(draft?.prepared ?? null);
    const [added, setAdded] = React.useState(draft?.added ?? '');
    const [delivery, setDelivery] = React.useState<'idle' | 'sending' | 'sent'>('idle');
    const started = React.useRef(false);
    // Going back to the cards lets the person choose again. A push while writing keeps the original selection.
    const held = added.trim() !== '' && prepared !== null;
    React.useEffect(() => {
        if (wanted) return;
        asked.current = null;
        setPrepared(null);
        if (delivery === 'sent') {
            started.current = false;
            setDelivery('idle');
            setAdded('');
        }
    }, [delivery, wanted]);
    React.useEffect(() => {
        if (!wanted || acceptedRowIds.length === 0 || sendBlocked || asked.current?.key === key || held) return;
        const request = { key };
        asked.current = request;
        const selected = new Set(acceptedRowIds);
        const chosen = rows.filter(row => selected.has(row.rowId));
        void prepare(acceptedRowIds).then(message => {
            if (asked.current === request) setPrepared({ key, message, rows: chosen, rowIds: acceptedRowIds });
        });
    }, [acceptedRowIds, held, key, prepare, rows, sendBlocked, wanted]);
    const current = prepared?.key === key || held ? prepared : null;
    const message = current?.message ?? null;
    const remember = (text: string, selection: Prepared | null) => {
        if (draftKey === undefined || !draftLifetime?.isCurrent()) return;
        if (text.trim() === '') {
            clearRetainedWalkMessage(draftLifetime, draftKey);
        } else if (selection?.message) {
            const owner = readServerAccountScopeOwnerLifetime(draftLifetime);
            const drafts = retained.get(owner) ?? new Map<string, WalkDraft>();
            drafts.set(draftKey, { added: text, prepared: selection });
            retained.set(owner, drafts);
        }
    };
    React.useEffect(() => {
        if (current?.message && wanted && !started.current) remember(added, current);
    }, [added, current, draftKey, draftLifetime, wanted]);
    /** Exactly what goes out: the prepared text and under it what the person added. */
    const text = message ? [message.text, added.trim()].filter(Boolean).join('\n\n') : null;
    const disabled = !message || sendBlocked || delivery !== 'idle';
    const send = async (destination: 'start' | 'elsewhere') => {
        if (!current || !message || text === null || disabled || started.current) return;
        started.current = true;
        setDelivery('sending');
        let sent = false;
        try {
            sent = await props.send(destination, current.rowIds, text, message.preview);
            if (sent) clearRetainedWalkMessage(draftLifetime, draftKey);
        } finally {
            if (!sent) started.current = false;
            setDelivery(sent ? 'sent' : 'idle');
        }
    };
    return {
        failed: current !== null && message === null, folder: message?.folder ?? null, text,
        rows: current?.rows, disabled, starting: delivery === 'sending',
        added, add: (text: string) => { if (delivery !== 'sent') { remember(text, current); setAdded(text); } },
        retry: () => { asked.current = null; setPrepared(null); },
        start: () => send('start'),
        elsewhere: () => send('elsewhere'),
    };
}
