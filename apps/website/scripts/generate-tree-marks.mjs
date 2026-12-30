#!/usr/bin/env node
/**
 * Writes public/r11/marks/tree.svg, the logos of the home tree's "Works with" rows as one sprite, and
 * public/r11/marks/more.svg, the other logos of /integrations. Run it after adding a
 * service or changing a mark (`pnpm run generate:tree-marks`); src/r11/featureTree.test.ts and scenes/integrations/choir.test.ts fail while they are behind.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { moreMarksSVG, treeMarksSVG } from '../src/r11/engines/home-tree-html.js';
import { MORE_MARKS_URL, TREE_MARKS_URL } from '../src/r11/engines/tree-mark.js';
import { writeChangedFileSync } from './writeChangedFile.mjs';

const target = (url) => path.join(path.dirname(fileURLToPath(import.meta.url)), '../public', url);
writeChangedFileSync(target(TREE_MARKS_URL), treeMarksSVG());
writeChangedFileSync(target(MORE_MARKS_URL), moreMarksSVG());
