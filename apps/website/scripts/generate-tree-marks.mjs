#!/usr/bin/env node
/**
 * Writes public/r11/marks/tree.svg, the logos of the home tree's "Works with" rows as one sprite. Run it after adding a
 * service or changing a mark (`pnpm run generate:tree-marks`); src/r11/featureTree.test.ts fails while it is behind.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { TREE_MARKS_URL, treeMarksSVG } from '../src/r11/engines/home-tree-html.js';
import { writeChangedFileSync } from './writeChangedFile.mjs';

const target = path.join(path.dirname(fileURLToPath(import.meta.url)), '../public', TREE_MARKS_URL);
writeChangedFileSync(target, treeMarksSVG());
