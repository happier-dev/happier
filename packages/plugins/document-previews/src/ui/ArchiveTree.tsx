import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, Tree, type TreeItem } from '@happier-dev/plugin-ui';
import type { PreviewPart } from '../preview.js';
import { useDocumentPreviewCopy } from './copy.js';

type Branch = { key: string; title: string; children: Map<string, Branch | Leaf> };
type Leaf = { key: string; title: string; link: boolean };

function archiveTree(parts: readonly PreviewPart[]): Branch {
    const root: Branch = { key: '', title: '', children: new Map() };
    let folderKey = 0;
    for (const part of parts) {
        if (typeof part.label !== 'string') continue;
        const segments = part.label.split('/');
        const isFolder = part.kind === 'folder';
        if (isFolder && segments.at(-1) === '') segments.pop();
        const title = isFolder ? undefined : segments.pop();
        let folder = root;
        for (const name of segments) {
            const lookup = 'folder:' + name;
            const existing = folder.children.get(lookup);
            if (existing && 'children' in existing) {
                folder = existing;
            } else {
                const child: Branch = { key: 'folder:' + folderKey++, title: name || '/', children: new Map() };
                folder.children.set(lookup, child);
                folder = child;
            }
        }
        if (title !== undefined) folder.children.set('entry:' + part.id, { key: part.id, title: title || part.label || '/', link: part.kind === 'symlink' });
    }
    return root;
}

/** A lone root folder opens on its first file, so the archive never opens on one collapsed row. */
function archiveOpening(root: Branch): Readonly<{ expanded: readonly string[]; file: string | null }> {
    const [only] = root.children.values();
    if (root.children.size !== 1 || !only || !('children' in only)) return { expanded: [], file: null };
    const file = [...only.children.values()].find((node): node is Leaf => !('children' in node) && !node.link);
    return { expanded: [only.key], file: file?.key ?? null };
}

function visibleTree(root: Branch, expanded: ReadonlySet<string>): TreeItem[] {
    const rows: TreeItem[] = [];
    const stack: { node: Branch | Leaf; depth: number; parentKey: string | null }[] = [];
    const push = (branch: Branch, parentKey: string | null, depth: number) => {
        for (const node of [...branch.children.values()].reverse()) stack.push({ node, parentKey, depth });
    };
    push(root, null, 0);
    while (stack.length > 0) {
        const { node, depth, parentKey } = stack.pop()!;
        const kind = 'children' in node ? 'branch' : 'leaf';
        const isExpanded = expanded.has(node.key);
        rows.push({
            key: node.key, depth, parentKey, kind, title: node.title, expanded: isExpanded,
            ...(kind === 'branch' ? { mark: <Icon name="folder" /> }
                : 'link' in node && node.link ? { mark: <Icon name="link" /> } : {}),
        });
        if (isExpanded && 'children' in node) push(node, node.key, depth + 1);
    }
    return rows;
}

export function ArchiveTree({ parts, selected, onSelect }: Readonly<{
    parts: readonly PreviewPart[];
    selected: string | null;
    onSelect(id: string): void;
}>) {
    const copy = useDocumentPreviewCopy();
    const root = useMemo(() => archiveTree(parts), [parts]);
    const opening = useMemo(() => archiveOpening(root), [root]);
    const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set(opening.expanded));
    const opened = useRef(false);
    useEffect(() => {
        if (opened.current) return;
        opened.current = true;
        if (selected === null && opening.file !== null) onSelect(opening.file);
    }, [onSelect, opening, selected]);
    const rows = useMemo(() => visibleTree(root, expanded), [root, expanded]);
    const setBranch = (key: string, value: boolean) => setExpanded(current => {
        const updated = new Set(current);
        if (value) updated.add(key);
        else updated.delete(key);
        return updated;
    });
    return <Tree
        testID="document-preview-archive-tree"
        accessibilityLabel={copy('archiveContents')}
        items={rows}
        selectedKey={selected}
        onExpandedChange={setBranch}
        onActivate={key => {
            if (key.startsWith('folder:')) setBranch(key, !expanded.has(key));
            else onSelect(key);
        }}
        expandLabel={row => copy('expand', { name: row.title })}
        collapseLabel={row => copy('collapse', { name: row.title })}
    />;
}
