export function trimPublicationLink(raw: string): string {
    return raw.slice(0, linkEnd(raw)).replace(/[.,!?;:]+$/u, '');
}

// Keep balanced brackets in the URL and leave surrounding prose untouched.
function linkEnd(raw: string): number {
    const open: { index: number; close: string }[] = [];
    for (let index = 0; index < raw.length; index += 1) {
        const char = raw[index];
        if (char === '(' || char === '[') open.push({ index, close: char === '(' ? ')' : ']' });
        else if (char === ')' || char === ']') {
            if (open.at(-1)?.close !== char) return open[0]?.index ?? index;
            open.pop();
        }
    }
    return open[0]?.index ?? raw.length;
}
