/** Keep untouched runs out of a paragraph edit. Offsets in both editor APIs are UTF-16. */
export function textSpan(before: string, after: string) {
    const old = Array.from(before);
    const next = Array.from(after);
    let first = 0;
    while (first < old.length && old[first] === next[first]) first++;
    let oldEnd = old.length;
    let nextEnd = next.length;
    while (oldEnd > first && nextEnd > first && old[oldEnd - 1] === next[nextEnd - 1]) {
        oldEnd--;
        nextEnd--;
    }
    const start = old.slice(0, first).join('').length;
    const removed = old.slice(first, oldEnd).join('');
    return { start, end: start + removed.length, removed, text: next.slice(first, nextEnd).join('') };
}
