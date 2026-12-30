const CITATION_PREFIX = '\uE200cite\uE202';
const CITATION_MARKER = /\uE200cite(?:\uE202[A-Za-z0-9]+)+\uE201/gu;

export function stripCodexCitationMarkers(text: string): string {
    return text.replace(CITATION_MARKER, '');
}

export function splitCodexAssistantDelta(delta: string): Readonly<{ text: string; citationTail?: string }> {
    const text = stripCodexCitationMarkers(delta);
    const start = text.lastIndexOf('\uE200');
    if (start === -1) return { text };
    const tail = text.slice(start);
    if (CITATION_PREFIX.startsWith(tail)
        || (tail.startsWith(CITATION_PREFIX) && /^[A-Za-z0-9\uE202]*$/u.test(tail.slice(CITATION_PREFIX.length)))) {
        return { text: text.slice(0, start), citationTail: tail };
    }
    return { text };
}
