export function trimPublicationLink(raw: string): string {
    return raw.slice(0, linkEnd(raw)).replace(/[.,!?;:]+$/u, '');
}

// Keep parentheses inside the URL and leave surrounding prose untouched.
function linkEnd(raw: string): number {
    const open: { index: number; close: string }[] = [];
    let index = 0;
    for (; index < raw.length; index += 1) {
        const char = raw[index];
        if (char === '(' || char === '[') open.push({ index, close: char === '(' ? ')' : ']' });
        else if (char === ')' || char === ']') {
            if (open.at(-1)?.close !== char) break;
            open.pop();
        }
    }
    return open.find(bracket => bracket.close === ']')?.index ?? index;
}
