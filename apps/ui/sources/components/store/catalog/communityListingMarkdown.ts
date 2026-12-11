const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (character) => ESC[character as keyof typeof ESC]);

const safeHttpsUrl = (value: string) => /^https:\/\/[^\s"'<>)]+$/.test(value.trim()) ? value.trim() : null;

function renderInline(raw: string) {
    let output = escapeHtml(raw);
    // Keep code spans literal while rendering the remaining inline Markdown.
    const codeSpans: string[] = [];
    output = output.replace(/`([^`]+)`/g, (_match, code) => {
        const index = codeSpans.push(`<code>${code}</code>`) - 1;
        return `\u0000CODE${index}\u0000`;
    });
    // Public listing descriptions only link to HTTPS URLs; other schemes remain plain text.
    output = output.replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_match, label, href) => {
        const url = safeHttpsUrl(href.replace(/&amp;/g, '&'));
        return url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer">${label}</a>` : label;
    });
    output = output.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    output = output.replace(/\*([^*]+)\*/g, '<em>$1</em>');
    return output.replace(/\u0000CODE(\d+)\u0000/g, (_match, index) => codeSpans[Number(index)] ?? '');
}

/**
 * The Store's single HTML boundary for Community listing Markdown. Raw HTML stays text and only HTTPS links become
 * anchors so hosts can display the same frozen listing description without opening a second parser policy.
 */
export function renderCommunityListingMarkdown(markdown: unknown) {
    const text = String(markdown ?? '').replace(/\r\n?/g, '\n').trim();
    if (!text) return '';

    const lines = text.split('\n');
    const blocks: string[] = [];
    let index = 0;

    while (index < lines.length) {
        const line = lines[index];
        if (!line.trim()) {
            index += 1;
            continue;
        }

        const fence = /^```([a-zA-Z0-9_-]*)\s*$/.exec(line.trim());
        if (fence) {
            index += 1;
            const codeLines: string[] = [];
            while (index < lines.length && !lines[index].trim().startsWith('```')) {
                codeLines.push(lines[index]);
                index += 1;
            }
            if (index < lines.length) index += 1;
            blocks.push(`<pre><code>${escapeHtml(codeLines.join('\n'))}</code></pre>`);
            continue;
        }

        const heading = /^(#{1,6})\s+(.+)$/.exec(line.trim());
        if (heading) {
            const level = heading[1].length <= 2 ? 'h3' : 'h4';
            blocks.push(`<${level}>${renderInline(heading[2].trim())}</${level}>`);
            index += 1;
            continue;
        }

        if (/^\s*[-*+]\s+/.test(line)) {
            const items: string[] = [];
            while (index < lines.length && /^\s*[-*+]\s+/.test(lines[index])) {
                items.push(`<li>${renderInline(lines[index].replace(/^\s*[-*+]\s+/, '').trim())}</li>`);
                index += 1;
            }
            blocks.push(`<ul>${items.join('')}</ul>`);
            continue;
        }

        if (/^\s*\d+\.\s+/.test(line)) {
            const items: string[] = [];
            while (index < lines.length && /^\s*\d+\.\s+/.test(lines[index])) {
                items.push(`<li>${renderInline(lines[index].replace(/^\s*\d+\.\s+/, '').trim())}</li>`);
                index += 1;
            }
            blocks.push(`<ol>${items.join('')}</ol>`);
            continue;
        }

        if (/^\s*>\s?/.test(line)) {
            const quoteLines: string[] = [];
            while (index < lines.length && /^\s*>\s?/.test(lines[index])) {
                quoteLines.push(lines[index].replace(/^\s*>\s?/, ''));
                index += 1;
            }
            blocks.push(`<blockquote><p>${renderInline(quoteLines.join(' ').trim())}</p></blockquote>`);
            continue;
        }

        const paragraphLines: string[] = [];
        while (
            index < lines.length
            && lines[index].trim()
            && !/^```/.test(lines[index].trim())
            && !/^#{1,6}\s+/.test(lines[index].trim())
            && !/^\s*[-*+]\s+/.test(lines[index])
            && !/^\s*\d+\.\s+/.test(lines[index])
            && !/^\s*>\s?/.test(lines[index])
        ) {
            paragraphLines.push(lines[index].trim());
            index += 1;
        }
        blocks.push(`<p>${renderInline(paragraphLines.join(' '))}</p>`);
    }

    return blocks.join('');
}
