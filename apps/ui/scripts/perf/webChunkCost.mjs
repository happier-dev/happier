import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

// W59 A11's largest shared Metro chunk. Its 218 boot preloads included
// multiple shared groups. Require more than one group, so optimizing the
// number of requests remains possible without reviving Expo's global common.
// Allow 25% per-group headroom for SDK 58's different module grouping.
const maxSharedChunkBytes = Math.floor(13_331_749 * 1.25);
// A11's 218 script preloads plus the index and Metro runtime scripts.
const maxDocumentScriptBytes = 56_641_404 + 9_812_962 + 4_394;
const minSharedChunks = 2;
// P03 Expo 58 budgets from the A13 request storm and repeated route URLs.
const maxSharedChunks = 200;
const entryScriptCeilingBytes = 2 * 1024 * 1024;

function getDocumentScriptNames(html) {
    const scripts = new Set();
    for (const [tag] of html.matchAll(/<script\b[^>]*>|<link\b[^>]*>/gu)) {
        const isModulePreload = /\brel="modulepreload"/u.test(tag);
        const isScriptPreload = /\brel="preload"/u.test(tag) && /\bas="script"/u.test(tag);
        const href = tag.startsWith('<script')
            ? /\bsrc="([^"]+)"/u.exec(tag)?.[1]
            : (isModulePreload || isScriptPreload) && /\bhref="([^"]+)"/u.exec(tag)?.[1];
        if (!href) continue;
        const path = new URL(href, 'https://export.invalid').pathname;
        const name = /\/_expo\/static\/js\/web\/([^/]+\.js)$/u.exec(path)?.[1];
        if (name) scripts.add(name);
    }
    return scripts;
}

export async function verifyWebChunkCost(exportDir) {
    const jsDir = join(exportDir, '_expo/static/js/web');
    const names = (await readdir(jsDir)).filter(name => name.endsWith('.js'));
    const scripts = await Promise.all(names.map(async name => ({
        name,
        bytes: (await stat(join(jsDir, name))).size,
    })));
    scripts.sort((left, right) => right.bytes - left.bytes);
    const sharedChunks = scripts.filter(({ name }) => /^__(?:common|shared)-/.test(name));
    const largestShared = sharedChunks[0];
    const documentScripts = getDocumentScriptNames(await readFile(join(exportDir, 'index.html'), 'utf8'));
    const linkedScripts = scripts.filter(({ name }) => documentScripts.has(name));
    const entryScript = linkedScripts.find(({ name }) => /^index-.+\.js$/u.test(name));
    const documentScriptBytes = linkedScripts.reduce((total, { bytes }) => total + bytes, 0);
    if (sharedChunks.length < minSharedChunks || sharedChunks.length > maxSharedChunks
        || !largestShared || largestShared.bytes > maxSharedChunkBytes
        || (entryScript?.bytes ?? 0) >= entryScriptCeilingBytes
        || documentScriptBytes === 0 || documentScriptBytes > maxDocumentScriptBytes) {
        throw new Error(
            `Web chunk cost exceeded limits. Shared chunks ${sharedChunks.length} (minimum ${minSharedChunks}) (maximum ${maxSharedChunks}). ` +
            `Largest shared chunk ${largestShared?.name ?? 'missing'} ${largestShared?.bytes ?? 0} bytes (maximum ${maxSharedChunkBytes}). ` +
            `Entry script ${entryScript?.name ?? 'missing'} ${entryScript?.bytes ?? 0} bytes (must be below ${entryScriptCeilingBytes}). ` +
            `Document scripts ${documentScriptBytes} bytes (maximum ${maxDocumentScriptBytes}).`,
        );
    }
    return { scripts: scripts.length, sharedChunks: sharedChunks.length, largestShared, documentScriptBytes };
}
