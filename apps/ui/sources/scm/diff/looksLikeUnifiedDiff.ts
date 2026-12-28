export function looksLikeUnifiedDiff(diff: string): boolean {
    const text = typeof diff === 'string' ? diff.trim() : '';
    if (!text) return false;
    // Diff body lines have a prefix; a binary marker is an entire unprefixed line.
    if (/^(?:Binary files .+ differ|GIT binary patch)\r?$/im.test(text)) return false;

    // Unified diffs always include at least one hunk marker.
    // Header-only diffs (rename-only, mode-only, empty-file adds/deletes, etc.) are not reliably renderable
    // and can trigger crashes in third-party viewers like Pierre.
    return text.includes('@@');
}
