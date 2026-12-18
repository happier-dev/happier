import { expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierFactStrip, type HappierFactStripTextProps } from './FactStrip.js';
import { ChartInteractionProvider } from './ChartDatum.js';

function RoleText(props: HappierFactStripTextProps) {
  return <span data-role={props.role} aria-hidden={props['aria-hidden']}>{props.children}</span>;
}

const facts = [
  { key: 'status', label: 'Status', value: 'Ready', detail: <>into <strong>main</strong></> },
  { key: 'checks', label: 'Checks', value: '2 failing', detail: 'Vercel' },
  { key: 'reviewers', label: 'Reviewers', value: 'Waiting on you' },
];

it('reads each fact as one named group without separate text stops', () => {
  const mount = mountThroughReactNativeWeb(<HappierFactStrip facts={facts} Text={RoleText} ruleColor="#ccc" layout="columns" divided reserveDetail />);
  try {
    const groups = [...mount.container.querySelectorAll('[role="group"]')];
    expect(groups.map(group => group.getAttribute('aria-label'))).toEqual([
      'Status: Ready, into main', 'Checks: 2 failing, Vercel', 'Reviewers: Waiting on you',
    ]);
    for (const group of groups) {
      for (const text of group.querySelectorAll('[data-role]')) {
        expect(text.closest('[aria-hidden="true"]')).toBeTruthy();
      }
    }
  } finally { mount.unmount(); }
});

it('holds a quiet line for a late detail side by side, and on a phone ends no card on an empty band', () => {
  const wide = mountThroughReactNativeWeb(<HappierFactStrip facts={facts} Text={RoleText} ruleColor="#ccc" layout="columns" divided reserveDetail />);
  const phone = mountThroughReactNativeWeb(<HappierFactStrip facts={facts} Text={RoleText} ruleColor="#ccc" layout="columns" divided reserveDetail narrow />);
  try {
    expect(wide.container.querySelectorAll('[data-role="detail"]')).toHaveLength(3);
    expect(phone.container.querySelectorAll('[data-role="detail"]')).toHaveLength(2);
  } finally { wide.unmount(); phone.unmount(); }
});

// C93-13: "at least $68.54 · Partly estimat…" was cut to one line beside free width in the Recap facts row.
it('wraps a column fact\'s quiet line onto a second line instead of cutting it, except where its room is held', () => {
  const LinesText = (props: HappierFactStripTextProps) => <span data-role={props.role} data-lines={props.numberOfLines}>{props.children}</span>;
  const lines = (reserveDetail: boolean) => {
    const mount = mountThroughReactNativeWeb(<HappierFactStrip facts={facts} Text={LinesText} ruleColor="#ccc" layout="columns" reserveDetail={reserveDetail} />);
    try { return mount.container.querySelector('[data-role="detail"]')?.getAttribute('data-lines'); } finally { mount.unmount(); }
  };
  expect(lines(false)).toBe('2');
  // A strip that holds one quiet line per fact for late details keeps exactly that line, so arrival moves nothing.
  expect(lines(true)).toBe('1');
});

// FO-DESIGN-GOV U-2: a model id in the numeral role read as a broken figure ("muse - spark - 1.3").
it('reads a name as text beside headline figures', () => {
  const mount = mountThroughReactNativeWeb(<HappierFactStrip Text={RoleText} ruleColor="#ccc" layout="columns" scale="headline"
    facts={[{ key: 'tokens', label: 'Tokens', value: '8M' }, { key: 'model', label: 'Go-to model', value: 'muse-spark-1.3', name: true }]} />);
  try {
    const roleOf = (value: string) => [...mount.container.querySelectorAll('[data-role]')].find(node => node.textContent === value)?.getAttribute('data-role');
    expect([roleOf('8M'), roleOf('muse-spark-1.3')]).toEqual(['headline', 'value']);
  } finally { mount.unmount(); }
});

// 77B Recap fact row: an abbreviated figure ("8M") keeps its exact reading, opened from the value where the host can.
it('opens a fact\'s exact reading from its value', () => {
  const mount = mountThroughReactNativeWeb(<ChartInteractionProvider renderDatum={(datum, visual, testID) =>
    <button data-testid={testID} aria-label={`${datum.label}: ${datum.value}`}>{visual}</button>}>
    <HappierFactStrip Text={RoleText} ruleColor="#ccc" layout="columns" scale="headline"
      facts={[{ key: 'tokens', testID: 'tokens', label: 'Tokens', value: '8M', datum: { label: 'Tokens', value: '7,962,999 tokens' } }]} />
  </ChartInteractionProvider>);
  try {
    const target = mount.container.querySelector('[data-testid="tokens.detail"]');
    expect(target?.tagName).toBe('BUTTON');
    expect(target?.getAttribute('aria-label')).toBe('Tokens: 7,962,999 tokens');
    expect(target?.textContent).toBe('8M');
  } finally { mount.unmount(); }
});
