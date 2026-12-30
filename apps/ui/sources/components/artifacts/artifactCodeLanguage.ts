const CODE_EXTENSIONS: Readonly<Record<string, string>> = {
    ts: 'TypeScript', tsx: 'TypeScript', js: 'JavaScript', jsx: 'JavaScript', mjs: 'JavaScript', cjs: 'JavaScript',
    json: 'JSON', py: 'Python', rs: 'Rust', go: 'Go', rb: 'Ruby', java: 'Java', kt: 'Kotlin', swift: 'Swift',
    sh: 'Shell', css: 'CSS', html: 'HTML', sql: 'SQL', yaml: 'YAML', yml: 'YAML', toml: 'TOML', c: 'C', cpp: 'C++',
};

function extensionOf(name: string | null | undefined): string | null {
    if (!name) return null;
    const match = /\.([a-z0-9]+)$/i.exec(name);
    return match ? match[1]!.toLowerCase() : null;
}

/** The language a text document is written in, from its source path or its title; `null` when it is prose. */
export function resolveArtifactCodeLanguage(document: Readonly<{ mime: unknown; path?: string | null; title: string | null | undefined }>): string | null {
    if (document.mime === 'text/markdown') return null;
    const ext = extensionOf(document.path) ?? extensionOf(document.title);
    return ext ? CODE_EXTENSIONS[ext] ?? null : null;
}

/** Whether a text document is a table of values. */
export function isArtifactTableDocument(document: Parameters<typeof resolveArtifactCodeLanguage>[0]): boolean {
    if (typeof document.mime === 'string' && /^text\/(csv|tab-separated-values)\b/iu.test(document.mime)) return true;
    return document.mime !== 'text/markdown' && /^(csv|tsv)$/u.test(extensionOf(document.path) ?? extensionOf(document.title) ?? '');
}

/** A code document reads as one fenced block, prose as it is written. */
export function artifactDocumentMarkdown(body: string, language: string | null): string {
    if (!language || body.length === 0) return body;
    let fenceLength = 3;
    for (const run of body.matchAll(/`+/g)) fenceLength = Math.max(fenceLength, run[0].length + 1);
    const fence = '`'.repeat(fenceLength);
    return `${fence}${language.toLowerCase()}\n${body}\n${fence}`;
}
