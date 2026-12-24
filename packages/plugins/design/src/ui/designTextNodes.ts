import { createElement, Fragment, type ReactNode } from 'react';
import { say } from './designText.js';

/** A sentence with elements inside it: each `{name}` becomes that node, wherever the language puts it. */
export function sayNodes(key: string, english: string, nodes: Readonly<Record<string, ReactNode>>): ReactNode[] {
    return say(key, english).split(/\{([A-Za-z][A-Za-z0-9_]*)\}/g)
        .map((part, index) => createElement(Fragment, { key: index }, index % 2 ? nodes[part] : part));
}
