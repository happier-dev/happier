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

const closesList = (entry: Placed) => entry.section.collapsible === true;

const optionKey = (option: SessionModelPickerOption) =>
  sessionModelSelectionKey(option.value);

/**
 * Nothing moves on arrival (DESIGN.md): rows already drawn keep their place while catalogs answer. A row that
 * arrives later joins its section only when nothing drawn sits below it; otherwise it goes after every drawn
 * row, under its section's own title (a Machine catalog answering after a Provider section was drawn). A new
 * section goes last. A section whose drawn rows are all gone takes its new rows in place, as a replacement.
 * The folded "Unavailable" group is the list's closing line, not a row of it: it stays last, and models that
 * arrive join their section above it instead of repeating that section's heading below.
 * A drawn section keeps whether it had a heading, in the owner's current words, so a heading never appears above rows already shown.
 * A section made only of rows already drawn elsewhere (a Favorite back from "Unavailable") is a regrouping, not an
 * arrival: it takes the builder's place.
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
    // A drawn heading stays drawn, in its owner's current words (a disclosure's count follows its rows).
    placed.push({ id: entry.id, sourceId: entry.sourceId, title: entry.title === undefined ? undefined : section.title ?? entry.title, section, options });
  }
  const ids = new Set(placed.map((entry) => entry.id));
  const drawnKeys = new Set(shown.flatMap((entry) => entry.keys));
  const builderIndex = new Map(sections.map((section, index) => [section.id, index]));
  for (const section of sections) {
    const arrived = pending.get(section.id)!;
    if (arrived.length === 0) continue;
    const own = placed.filter((entry) => entry.sourceId === section.id);
    const lastDrawn = placed.filter((entry) => entry.options.length > 0 && !closesList(entry)).at(-1);
    const ownDrawn = own.filter((entry) => entry.options.length > 0);
    if (ownDrawn.length > 0 && (closesList(ownDrawn[0]!) || ownDrawn.at(-1) === lastDrawn)) {
      ownDrawn.at(-1)!.options.push(...arrived);
    } else if (own.length > 0 && ownDrawn.length === 0) {
      own[0]!.options.push(...arrived);
    } else if (own.length === 0 && arrived.every((option) => drawnKeys.has(optionKey(option)))) {
      ids.add(section.id);
      const index = builderIndex.get(section.id)!;
      const before = placed.findIndex((entry) => (builderIndex.get(entry.sourceId) ?? -1) > index);
      placed.splice(before < 0 ? placed.length : before, 0,
        { id: section.id, sourceId: section.id, title: section.title, section, options: [...arrived] });
    } else {
      let id = ownDrawn.length > 0 ? `${section.id}:arrived` : section.id;
      for (let n = 2; ids.has(id); n += 1) id = `${section.id}:arrived:${n}`;
      ids.add(id);
      placed.push({ id, sourceId: section.id, title: section.title, section, options: [...arrived] });
    }
  }
  const filled = placed.filter((entry) => entry.options.length > 0);
  const drawn = [...filled.filter((entry) => !closesList(entry)), ...filled.filter(closesList)];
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

/**
 * The Agent's own models, while its catalog answers again: choosing a source can change what the catalog is asked
 * with, and until the new answer comes the models it last listed for this Agent and Machine stay.
 */
export function useNativeModelsWhileCatalogAnswers<TModel>(
  nativeModels: readonly TModel[],
  input: Readonly<{ catalogKey: string; pending: boolean }>,
): readonly TModel[] {
  const [answered, setAnswered] = React.useState({ catalogKey: input.catalogKey, nativeModels });
  if (input.pending) return answered.catalogKey === input.catalogKey ? answered.nativeModels : nativeModels;
  if (answered.catalogKey !== input.catalogKey || answered.nativeModels !== nativeModels) {
    setAnswered({ catalogKey: input.catalogKey, nativeModels });
  }
  return nativeModels;
}
