export function isBinaryContent(content: string): boolean {
    if (!content) return false;
    if (content.includes('\0')) return true;

    const len = content.length;
    const maxAllowed = Math.floor(len * 0.1);

    let nonPrintableCount = 0;
    for (let i = 0; i < len; i++) {
        const code = content.charCodeAt(i);
        if (code < 32 && code !== 9 && code !== 10 && code !== 13) {
            nonPrintableCount += 1;
            if (nonPrintableCount > maxAllowed) return true;
        }
    }

    return false;
}
