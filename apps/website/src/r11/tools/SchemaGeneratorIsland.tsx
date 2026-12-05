import { useMemo, useState } from 'react';

import { CodeOutput, CopyButton, Field, TextArea, TextInput } from './controls';
import {
  buildJsonLd,
  jsonLdScript,
  richResultGaps,
  SCHEMA_TYPES,
  type Fields,
  type Row,
  type SchemaType,
} from './jsonLd';

type FieldSpec = {
  key: string;
  label: string;
  placeholder?: string;
  kind?: 'text' | 'url' | 'date' | 'area' | 'lines' | 'select';
  options?: readonly string[];
};

const APP_CATEGORIES = [
  'DeveloperApplication',
  'BusinessApplication',
  'UtilitiesApplication',
  'DesignApplication',
  'EducationalApplication',
  'FinanceApplication',
  'GameApplication',
  'HealthApplication',
  'LifestyleApplication',
  'MultimediaApplication',
  'SecurityApplication',
  'SocialNetworkingApplication',
  'TravelApplication',
] as const;

const FIELDS: Record<
  Exclude<SchemaType, 'FAQPage' | 'BreadcrumbList'>,
  FieldSpec[]
> = {
  SoftwareApplication: [
    { key: 'name', label: 'Name', placeholder: 'Acme' },
    {
      key: 'description',
      label: 'Description',
      kind: 'area',
      placeholder: 'What it does, in a sentence or two.',
    },
    {
      key: 'applicationCategory',
      label: 'Category',
      kind: 'select',
      options: APP_CATEGORIES,
    },
    {
      key: 'operatingSystem',
      label: 'Operating systems',
      placeholder: 'macOS, Windows, Linux',
    },
    { key: 'url', label: 'URL', kind: 'url', placeholder: 'https://acme.dev' },
    { key: 'softwareVersion', label: 'Version', placeholder: '2.4.0' },
    { key: 'price', label: 'Price', placeholder: '0' },
    { key: 'priceCurrency', label: 'Currency', placeholder: 'USD' },
    { key: 'ratingValue', label: 'Rating', placeholder: '4.8' },
    { key: 'ratingCount', label: 'Number of ratings', placeholder: '120' },
  ],
  Organization: [
    { key: 'name', label: 'Name', placeholder: 'Acme Inc.' },
    {
      key: 'url',
      label: 'Website',
      kind: 'url',
      placeholder: 'https://acme.dev',
    },
    {
      key: 'logo',
      label: 'Logo URL',
      kind: 'url',
      placeholder: 'https://acme.dev/logo.png',
    },
    { key: 'description', label: 'Description', kind: 'area' },
    { key: 'email', label: 'Contact email', placeholder: 'hello@acme.dev' },
    {
      key: 'sameAs',
      label: 'Profiles (one URL per line)',
      kind: 'lines',
      placeholder: 'https://github.com/acme\nhttps://x.com/acme',
    },
  ],
  Article: [
    {
      key: 'headline',
      label: 'Headline',
      placeholder: 'How we cut CI time in half',
    },
    { key: 'description', label: 'Description', kind: 'area' },
    {
      key: 'url',
      label: 'Article URL',
      kind: 'url',
      placeholder: 'https://acme.dev/blog/ci',
    },
    {
      key: 'image',
      label: 'Image URL',
      kind: 'url',
      placeholder: 'https://acme.dev/blog/ci.png',
    },
    { key: 'authorName', label: 'Author', placeholder: 'Ada Lovelace' },
    { key: 'authorUrl', label: 'Author URL', kind: 'url' },
    { key: 'publisherName', label: 'Publisher', placeholder: 'Acme' },
    { key: 'publisherLogo', label: 'Publisher logo URL', kind: 'url' },
    { key: 'datePublished', label: 'Published', kind: 'date' },
    { key: 'dateModified', label: 'Last updated', kind: 'date' },
  ],
};

const ROW_LABELS: Record<
  'FAQPage' | 'BreadcrumbList',
  { a: string; b: string; add: string; area: boolean }
> = {
  FAQPage: { a: 'Question', b: 'Answer', add: 'Add a question', area: true },
  BreadcrumbList: { a: 'Name', b: 'URL', add: 'Add a level', area: false },
};

const NOTES: Record<SchemaType, string> = {
  SoftwareApplication:
    'Google’s software rich result needs a name, a price (0 for free) and a rating.',
  Organization:
    'Put it on your home page. Profiles in sameAs tie your site to GitHub and social accounts.',
  Article:
    'Use the real publish and update dates; keep dateModified in step with the visible date.',
  FAQPage:
    'Google shows FAQ rich results only for well-known government and health sites. Other consumers still read it.',
  BreadcrumbList: 'List the trail from the home page to this page, in order.',
};

const INITIAL_FIELDS: Record<SchemaType, Fields> = {
  SoftwareApplication: {
    name: 'Acme',
    applicationCategory: 'DeveloperApplication',
    operatingSystem: 'macOS, Windows, Linux',
    price: '0',
    priceCurrency: 'USD',
  },
  Organization: {},
  Article: {},
  FAQPage: {},
  BreadcrumbList: {},
};

const INITIAL_ROWS: Record<'FAQPage' | 'BreadcrumbList', Row[]> = {
  FAQPage: [
    { a: '', b: '' },
    { a: '', b: '' },
  ],
  BreadcrumbList: [
    { a: 'Home', b: 'https://acme.dev/' },
    { a: '', b: '' },
  ],
};

const NO_ROWS: Row[] = [];

function isRowType(type: SchemaType): type is 'FAQPage' | 'BreadcrumbList' {
  return type === 'FAQPage' || type === 'BreadcrumbList';
}

export function SchemaGeneratorIsland() {
  const [type, setType] = useState<SchemaType>('SoftwareApplication');
  const [fields, setFields] = useState(INITIAL_FIELDS);
  const [rows, setRows] = useState(INITIAL_ROWS);

  const current = fields[type];
  const currentRows = isRowType(type) ? rows[type] : NO_ROWS;
  const setField = (key: string) => (value: string) =>
    setFields((all) => ({ ...all, [type]: { ...all[type], [key]: value } }));
  const setRow = (index: number, part: keyof Row, value: string) => {
    if (!isRowType(type)) return;
    setRows((all) => ({
      ...all,
      [type]: all[type].map((row, i) =>
        i === index ? { ...row, [part]: value } : row,
      ),
    }));
  };

  const script = useMemo(
    () => jsonLdScript(buildJsonLd(type, current, currentRows)),
    [type, current, currentRows],
  );
  const gaps = richResultGaps(type, current, currentRows);

  return (
    <div className="tl-split">
      <div className="tl-form">
        <div className="tl-types" role="group" aria-label="Schema type">
          {SCHEMA_TYPES.map((candidate) => (
            <button
              key={candidate}
              type="button"
              className="tl-chip"
              aria-pressed={candidate === type}
              onClick={() => setType(candidate)}
            >
              {candidate}
            </button>
          ))}
        </div>
        <div className="tl-group">
          <p className="tl-group__note">{NOTES[type]}</p>
          {isRowType(type) ? (
            <>
              <ol className="tl-rows">
                {rows[type].map((row, index) => (
                  <li key={index} className="tl-row">
                    <span className="tl-row__n tnum" aria-hidden="true">
                      {index + 1}
                    </span>
                    <div className="tl-row__fields">
                      <TextInput
                        label={`${ROW_LABELS[type].a} ${index + 1}`}
                        value={row.a}
                        onChange={(value) => setRow(index, 'a', value)}
                      />
                      {ROW_LABELS[type].area ? (
                        <TextArea
                          label={`${ROW_LABELS[type].b} ${index + 1}`}
                          value={row.b}
                          rows={2}
                          onChange={(value) => setRow(index, 'b', value)}
                        />
                      ) : (
                        <TextInput
                          label={`${ROW_LABELS[type].b} ${index + 1}`}
                          type="url"
                          value={row.b}
                          onChange={(value) => setRow(index, 'b', value)}
                        />
                      )}
                    </div>
                    {rows[type].length > 1 ? (
                      <button
                        type="button"
                        className="tl-link tl-row__rm"
                        aria-label={`Remove ${ROW_LABELS[type].a.toLowerCase()} ${index + 1}`}
                        onClick={() =>
                          setRows((all) => ({
                            ...all,
                            [type]: all[type].filter((_, i) => i !== index),
                          }))
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </li>
                ))}
              </ol>
              <button
                type="button"
                className="btn btn--ghost tl-btn"
                onClick={() =>
                  setRows((all) => ({
                    ...all,
                    [type]: [...all[type], { a: '', b: '' }],
                  }))
                }
              >
                {ROW_LABELS[type].add}
              </button>
            </>
          ) : (
            <div className="tl-grid2">
              {FIELDS[type].map((spec) =>
                spec.kind === 'area' || spec.kind === 'lines' ? (
                  <div key={spec.key} className="tl-span2">
                    <TextArea
                      label={spec.label}
                      value={current[spec.key] ?? ''}
                      onChange={setField(spec.key)}
                      placeholder={spec.placeholder}
                      rows={spec.kind === 'lines' ? 3 : 2}
                      mono={spec.kind === 'lines'}
                    />
                  </div>
                ) : spec.kind === 'select' ? (
                  <Field key={spec.key} label={spec.label}>
                    {(id) => (
                      <select
                        id={id}
                        className="tl-input"
                        value={current[spec.key] ?? ''}
                        onChange={(event) =>
                          setField(spec.key)(event.currentTarget.value)
                        }
                      >
                        <option value="">Choose…</option>
                        {spec.options?.map((option) => (
                          <option key={option} value={option}>
                            {option}
                          </option>
                        ))}
                      </select>
                    )}
                  </Field>
                ) : (
                  <TextInput
                    key={spec.key}
                    label={spec.label}
                    type={
                      spec.kind === 'url' || spec.kind === 'date'
                        ? spec.kind
                        : 'text'
                    }
                    value={current[spec.key] ?? ''}
                    onChange={setField(spec.key)}
                    placeholder={spec.placeholder}
                  />
                ),
              )}
            </div>
          )}
        </div>
      </div>

      <div className="tl-side">
        <CodeOutput
          label="JSON-LD"
          text={script}
          actions={<CopyButton text={script} />}
        />
        <p className="tl-side__note" data-state={gaps.length ? 'gap' : 'ok'}>
          {gaps.length ? (
            <>Still missing: {gaps.join(', ')}.</>
          ) : (
            <>Complete for this type.</>
          )}{' '}
          Test it in Google’s{' '}
          <a
            href="https://search.google.com/test/rich-results"
            target="_blank"
            rel="noopener noreferrer"
          >
            Rich Results Test
          </a>{' '}
          or the{' '}
          <a
            href="https://validator.schema.org/"
            target="_blank"
            rel="noopener noreferrer"
          >
            Schema.org validator
          </a>
          .
        </p>
      </div>
    </div>
  );
}
