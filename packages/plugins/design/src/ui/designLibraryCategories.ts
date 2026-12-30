import { say, sayCount } from './designText.js';

export function designLibraryCategories<Block extends Readonly<{ category?: string; title: string }>>(
  blocks: readonly Block[],
  query = '',
): ReadonlyMap<string, readonly Block[]> {
  const needle = query.trim().toLowerCase();
  const categories = new Map<string, Block[]>();
  for (const block of blocks) {
    const category = block.category ?? say('plugins.design.ui.components', 'Components');
    if (needle && !block.title.toLowerCase().includes(needle) && !category.toLowerCase().includes(needle)) continue;
    const entries = categories.get(category);
    if (entries) entries.push(block);
    else categories.set(category, [block]);
  }
  return categories;
}

export function designLibraryBlockDetail(revision: number, parameters: number) {
  return parameters === 0 ? `v${revision}`
    : `v${revision} · ${sayCount(parameters, ['plugins.design.ui.1EditableParameter', '1 editable parameter'], ['plugins.design.ui.editableParameters', '{count} editable parameters'])}`;
}
