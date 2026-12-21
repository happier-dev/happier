import { describe, expect, it } from 'vitest';

import type { SessionModelPickerOption, SessionModelPickerSection } from './buildSessionModelPickerSections';
import { keepShownModelPickerRows } from './keepShownModelPickerRows';

const option = (modelId: string): SessionModelPickerOption => ({
  value: { agentTargetKey: 'agent:opencode', providerConnectionId: null, modelId },
  label: modelId,
});
const unavailable = (count: number): SessionModelPickerSection => ({
  id: 'unavailable', title: `Unavailable (${count})`, collapsible: true,
  options: ['gone-1', 'gone-2', 'gone-3'].slice(0, count).map(option),
});

describe('keepShownModelPickerRows', () => {
  it('keeps a drawn disclosure heading in place with its owner\'s current count', () => {
    const native: SessionModelPickerSection = { id: 'native', title: 'Built-in', options: [option('cli')] };
    const first = keepShownModelPickerRows([], [native, unavailable(2)]);
    const next = keepShownModelPickerRows(first.shown, [native, unavailable(3)]);
    expect(next.sections.map((section) => section.title)).toEqual(['Built-in', 'Unavailable (3)']);
    expect(next.shown.map((entry) => entry.title)).toEqual(['Built-in', 'Unavailable (3)']);
  });

  it('adds late models to their drawn section above the disclosure that closes the list', () => {
    const first = keepShownModelPickerRows([], [{ id: 'native', title: 'Built-in', options: [option('cli')] }, unavailable(1)]);
    const next = keepShownModelPickerRows(first.shown, [
      { id: 'native', title: 'Built-in', options: [option('cli'), option('big-pickle')] }, unavailable(1),
    ]);
    expect(next.sections.map((section) => [section.title, section.options.map((entry) => entry.label)])).toEqual([
      ['Built-in', ['cli', 'big-pickle']],
      ['Unavailable (1)', ['gone-1']],
    ]);
  });

  it('returns a recovered Favorite to its owner\'s group and place: a drawn row that changes group is not an arrival', () => {
    const native: SessionModelPickerSection = { id: 'native', title: 'Built-in', options: [option('cli')] };
    const favorites: SessionModelPickerSection = { id: 'favorites', title: 'Favorites', options: [option('fav')] };
    const refused: SessionModelPickerSection = { id: 'unavailable', title: 'Unavailable (1)', collapsible: true, options: [option('fav')] };
    const folded = keepShownModelPickerRows([], [native, refused]);
    const recovered = keepShownModelPickerRows(folded.shown, [favorites, native]);
    expect(recovered.sections.map((section) => [section.title, section.options.map((entry) => entry.label)])).toEqual([
      ['Favorites', ['fav']],
      ['Built-in', ['cli']],
    ]);
  });
});
