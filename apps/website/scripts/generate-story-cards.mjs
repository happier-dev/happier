#!/usr/bin/env node
/**
 * Makes public/r11/stories/<slug>.svg, the small picture of every use case story on /use-cases (src/r11/scenes/stories/cards.js). The files are
 * never committed: `storyCards()` in vite.config.ts writes them whenever Vite starts on this site (both halves of the build, the dev server, Vitest)
 * and again when a story changes while a server runs. By hand: `node scripts/generate-story-cards.mjs`. A story that can't be drawn is left out with
 * a warning; the page then shows a snow globe in its place (pages/use-cases.js).
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { syncGeneratedDirectorySync } from './writeChangedFile.mjs';

const site = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const stories = path.join(site, 'src/r11/scenes/stories');
/** The module as it is on disk now, also in a server that has been running for a while. */
const fresh = (file) => import(`${pathToFileURL(file).href}?v=${statSync(file).mtimeMs}`);

export async function writeStoryCards() {
    const { cardSVG } = await fresh(path.join(stories, 'cards.js'));
    const sprite = readFileSync(path.join(site, 'public/r11/marks/tree.svg'), 'utf8');
    const files = new Map();
    for (const { name: slug } of readdirSync(stories, { withFileTypes: true }).filter((entry) => entry.isDirectory())) {
        try {
            const { default: story } = await fresh(path.join(stories, slug, 'story.js'));
            files.set(`${slug}.svg`, cardSVG({ slug, story, css: readFileSync(path.join(site, `public/r11/styles/use-cases/${slug}.css`), 'utf8'), sprite }));
        } catch (error) {
            console.warn(`story cards: no picture for ${slug} (${error?.message ?? error})`);
        }
    }
    return { cards: files.size, ...syncGeneratedDirectorySync(path.join(site, 'public/r11/stories'), files) };
}

/** The Vite plugin. */
export function storyCards() {
    return {
        name: 'happier:story-cards',
        async configResolved() {
            await writeStoryCards();
        },
        configureServer(server) {
            let timer;
            server.watcher.on('all', (_event, file) => {
                if (!/scenes\/stories\/.*\.js$|styles\/use-cases\/.*\.css$/.test(file.replaceAll('\\', '/'))) return;
                clearTimeout(timer);
                timer = setTimeout(() => void writeStoryCards(), 300);
            });
        },
    };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) console.log(await writeStoryCards());
