import { describe, expect, it } from 'vitest';
import { applyDesignParameters } from '../../artifacts/designParameters.js';
import { createFillTemplate, FILL_TEMPLATE_MEDIA } from '../../testkit/fillTemplate.js';
import {
  designBulkMapping,
  designBulkRow,
  parseDesignBulkRows,
} from './designBulkRows.js';

describe('Bulk rows', () => {
  it('reads RFC 4180 CSV: quoted commas, doubled quotes, line breaks inside quotes and CRLF rows', () => {
    const source = parseDesignBulkRows(
      'headline,subhead,notes\r\n"Acme v0.3 is here","Faster builds, calmer reviews.",hero\r\n' +
        'Instant previews,"Every branch gets a ""live"" URL\nin seconds.",\r\n\r\n',
      'launch-slides.csv',
    );
    expect(source.columns).toEqual(['headline', 'subhead', 'notes']);
    expect(source.records).toEqual([
      {
        headline: 'Acme v0.3 is here',
        subhead: 'Faster builds, calmer reviews.',
        notes: 'hero',
      },
      {
        headline: 'Instant previews',
        subhead: 'Every branch gets a "live" URL\nin seconds.',
        notes: '',
      },
    ]);
  });

  it('reads a JSON list of objects and refuses text that is neither shape', () => {
    expect(
      parseDesignBulkRows(
        '[{"headline":"One","size":90},{"badge":"New"}]',
        'rows.json',
      ),
    ).toEqual({
      name: 'rows.json',
      columns: ['headline', 'size', 'badge'],
      records: [{ headline: 'One', size: 90 }, { badge: 'New' }],
    });
    expect(() => parseDesignBulkRows('[1, 2]', 'rows.json')).toThrow(
      'Use a JSON list of objects, one per row.',
    );
    expect(() => parseDesignBulkRows('headline\n"open', 'rows.csv')).toThrow(
      'A quoted value is never closed.',
    );
    expect(() => parseDesignBulkRows('a,a\n1,2', 'rows.csv')).toThrow(
      'Two columns share a name in the first row.',
    );
    expect(() =>
      parseDesignBulkRows('headline\nOne,extra', 'rows.csv'),
    ).toThrow('Row 1 has more values than there are columns.');
  });

  it('maps columns to parameters by key or label, leaves the rest unused, and the owner applies the rows', () => {
    const work = createFillTemplate();
    const source = parseDesignBulkRows(
      'Headline,subhead,showBadge,headlineSize,theme,badgeStyle,notes\n' +
        'Acme v0.3 is here,Faster builds.,yes,110%,Dark,outline,hero\n' +
        ',No headline here.,no,100,light,Solid,\n',
      'launch.csv',
    );
    const mapping = designBulkMapping(source.columns, work.parameters ?? []);
    expect(mapping).toEqual({
      Headline: 'headline',
      subhead: 'subhead',
      showBadge: 'showBadge',
      headlineSize: 'headlineSize',
      theme: 'theme',
      badgeStyle: 'badgeStyle',
      notes: null,
    });
    const [first, second] = source.records.map((record) =>
      designBulkRow(record, mapping, work),
    );
    expect(first).toEqual({
      title: 'Acme v0.3 is here',
      values: {
        headline: 'Acme v0.3 is here',
        subhead: 'Faster builds.',
        showBadge: true,
        headlineSize: 110,
        theme: 'dark',
        badgeStyle: 'Outline',
      },
    });
    expect(second!.values).toMatchObject({
      headline: '',
      showBadge: false,
      headlineSize: 100,
      theme: 'light',
      badgeStyle: 'Solid',
    });
    expect(
      applyDesignParameters(work, FILL_TEMPLATE_MEDIA, { rows: [first!] }),
    ).toHaveLength(1);
    // An empty text cell is an answer: this slide has no subhead, whatever the design shows.
    expect(designBulkRow({ Headline: 'No subhead', subhead: '' }, mapping, work).values)
      .toEqual({ headline: 'No subhead', subhead: '' });
    // An empty required cell is the owner's refusal, with the row and key it names.
    expect(() =>
      applyDesignParameters(work, FILL_TEMPLATE_MEDIA, { rows: [first!, second!] }),
    ).toThrow(
      expect.objectContaining({
        code: 'design_template_invalid_values',
        details: {
          rowIndex: 1,
          key: 'headline',
          reason: 'A value is required.',
        },
      }),
    );
  });
});
