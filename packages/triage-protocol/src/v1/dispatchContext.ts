import type { TriageEntryLocatorV1, TriageEntryRefV1 } from './identity.js';
import type { TriageRowFactV1, TriageSourceEntrySnapshotV1 } from './observations.js';
import { normalizeTriageSingleLineV1 } from './text.js';

/**
 * The Tier-A projection one resolved entry contributes.
 *
 * Facts only: what the entry is, where it lives, what state it is in and what
 * it says about itself. The snapshot's bounded row facts are the last half of
 * that — a pull request's failing-checks fact is exactly the context a press
 * like "fix CI" needs the model to have, and it arrives resolved fresh at
 * dispatch rather than stringified into a prompt by a launch path. No prompt
 * framing, delimiter fence or instruction wrapper — the host owns escaping and
 * framing, and a resolver that writes its own makes two owners of it. A fresh
 * source-owned public URL is a navigation hint beside the facts, never identity
 * or authority; opaque routing tokens stay out. An already-read body contributes
 * its first paragraph only when the source supplies no row summary.
 */
export function projectTriageDispatchContext(input: Readonly<{
    entryRef: TriageEntryRefV1;
    snapshot: Pick<TriageSourceEntrySnapshotV1, 'state' | 'summary' | 'title' | 'scopeLabel' | 'facts'>;
    locator?: TriageEntryLocatorV1;
    body?: string;
    verificationInstruction?: string | undefined;
}>): string {
    const { entryRef, snapshot } = input;
    const state = snapshot.state.nativeLabel ?? snapshot.state.presentation;
    // Exact get may already carry a complete body. Keep its first paragraph as
    // useful context when the source has no row summary, without another read
    // or a second character budget. Later paragraphs remain available to tools.
    const bodyHead = snapshot.summary === undefined ? input.body?.trim().split(/\r?\n[\t ]*\r?\n/u, 1)[0] : undefined;
    const lines = [
        `${entryRef.kindId} ${entryRef.entryId} in ${snapshot.scopeLabel}`,
        `state: ${state}`,
        `title: ${snapshot.title}`,
        ...(input.locator?.webUrl === undefined ? [] : [`url: ${input.locator.webUrl}`]),
        ...(snapshot.summary === undefined
            ? bodyHead ? [`body: ${bodyHead}`] : []
            : [`summary: ${snapshot.summary}`]),
        ...(input.verificationInstruction ? [input.verificationInstruction] : []),
        ...snapshot.facts.flatMap((fact: TriageRowFactV1): string[] => {
            const line = projectTriageRowFactLine(fact);
            return line === null ? [] : [line];
        }),
    ];
    // Row facts are single-line by contract; a complete body paragraph can span
    // lines. Normalize once so each projected field occupies one context line.
    const projected = lines.map(normalizeTriageSingleLineV1).join('\n');
    return projected;
}

function projectTriageRowFactLine(fact: TriageRowFactV1): string | null {
    switch (fact.value.kind) {
        case 'text':
        case 'actor':
        case 'status':
            return `${fact.id}: ${fact.value.value}`;
        case 'number':
            // An approximate count stays approximate: a `~` is the source's own
            // word, and dropping it would present a sampled number as a total.
            return `${fact.id}: ${fact.value.approximate === true ? '~' : ''}${fact.value.value}`;
        case 'timestamp':
            // Absolute and locale-free. A relative label computed at read time
            // would already be stale by the time the model read it. Protocol
            // admits every safe integer while Date has a narrower range, so
            // preserve the bounded source number instead of throwing there.
            {
                const date = new Date(fact.value.atMs);
                return `${fact.id}: ${Number.isNaN(date.getTime())
                    ? String(fact.value.atMs)
                    : date.toISOString()}`;
            }
        // The source's own statement that this fact is loaded only in its
        // detail surface; projecting it here would contradict the arm.
        case 'detailOnly':
            return null;
    }
}
