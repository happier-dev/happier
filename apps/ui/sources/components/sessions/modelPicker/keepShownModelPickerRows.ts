import * as React from 'react';

import type {
  SessionModelPickerOption,
  SessionModelPickerSection,
} from './buildSessionModelPickerSections';
import { sessionModelSelectionKey } from './sessionModelSelectionKey';

/** What the open picker has drawn, in order: each drawn section, the built section it came from, its heading and its rows. */
export type ShownModelPickerLayout = readonly Readonly<{
  id: string;
  sourceId: string;
  title: string | undefined;
  keys: readonly string[];
}>[];

type Placed = {
  id: string;
  sourceId: string;
  title: string | undefined;
  section: SessionModelPickerSection;
  options: SessionModelPickerOption[];
};

const optionKey = (option: SessionModelPickerOption) =>
  sessionModelSelectionKey(option.value);

/**
 * Nothing moves on arrival (DESIGN.md): rows already drawn keep their place while catalogs answer. A row that
 * arrives later joins its section only when nothing drawn sits below it; otherwise it goes after every drawn
 * row, under its section's own title (a Machine catalog answering after a Provider section was drawn). A new
 * section goes last. A section whose drawn rows are all gone takes its new rows in place, as a replacement.
 * A drawn section keeps the heading it was drawn with, so a heading never appears above rows already shown.
 * The order the builder chose stands whenever everything was there when the list was first drawn.
 */
export function keepShownModelPickerRows(
  shown: ShownModelPickerLayout,
  sections: readonly SessionModelPickerSection[],
): Readonly<{
  sections: readonly SessionModelPickerSection[];
  shown: ShownModelPickerLayout;
}> {
  if (shown.length === 0) {
    return {
      sections,
      shown: sections.map((section) => ({
        id: section.id,
        sourceId: section.id,
        title: section.title,
        keys: section.options.map(optionKey),
      })),
    };
  }
  const built = new Map(sections.map((section) => [section.id, section]));
  const pending = new Map(
    sections.map((section) => [section.id, [...section.options]]),
  );
  const placed: Placed[] = [];
  for (const entry of shown) {
    const section = built.get(entry.sourceId);
    if (!section) continue;
    const rows = pending.get(entry.sourceId)!;
    const options = entry.keys.flatMap((key) => {
      const index = rows.findIndex((option) => optionKey(option) === key);
      return index < 0 ? [] : rows.splice(index, 1);
    });
    placed.push({ id: entry.id, sourceId: entry.sourceId, title: entry.title, section, options });
  }
  const ids = new Set(placed.map((entry) => entry.id));
  for (const section of sections) {
    const arrived = pending.get(section.id)!;
    if (arrived.length === 0) continue;
    const own = placed.filter((entry) => entry.sourceId === section.id);
    const lastDrawn = placed.filter((entry) => entry.options.length > 0).at(-1);
    const ownDrawn = own.filter((entry) => entry.options.length > 0);
    if (ownDrawn.length > 0 && ownDrawn.at(-1) === lastDrawn) {
      lastDrawn!.options.push(...arrived);
    } else if (own.length > 0 && ownDrawn.length === 0) {
      own[0]!.options.push(...arrived);
    } else {
      let id = ownDrawn.length > 0 ? `${section.id}:arrived` : section.id;
      for (let n = 2; ids.has(id); n += 1) id = `${section.id}:arrived:${n}`;
      ids.add(id);
      placed.push({ id, sourceId: section.id, title: section.title, section, options: [...arrived] });
    }
  }
  const drawn = placed.filter((entry) => entry.options.length > 0);
  return {
    sections: drawn.map((entry) => ({
      ...entry.section,
      id: entry.id,
      title: entry.title,
      options: entry.options,
    })),
    shown: drawn.map((entry) => ({
      id: entry.id,
      sourceId: entry.sourceId,
      title: entry.title,
      keys: entry.options.map(optionKey),
    })),
  };
}

/** One list's drawn layout, kept while it stays open on one Agent and source scope. */
export function useKeepShownModelPickerRows(
  sections: readonly SessionModelPickerSection[],
  listKey: string,
): readonly SessionModelPickerSection[] {
  const [kept, setKept] = React.useState(() => ({
    listKey,
    built: sections,
    ...keepShownModelPickerRows([], sections),
  }));
  if (kept.built === sections && kept.listKey === listKey) return kept.sections;
  // Adjusted during render (React's "state from previous render" pattern), so the drawn layout is never one render late.
  const next = {
    listKey,
    built: sections,
    ...keepShownModelPickerRows(kept.listKey === listKey ? kept.shown : [], sections),
  };
  setKept(next);
  return next.sections;
}
