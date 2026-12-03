import { expect, it } from 'vitest';
import { mountThroughReactNativeWeb } from '../../rnwMount.testSupport.js';
import { HappierFactStrip, type HappierFactStripTextProps } from './FactStrip.js';
import { ChartInteractionProvider } from './ChartDatum.js';

function RoleText(props: HappierFactStripTextProps) {
  return <span data-role={props.role}>{props.children}</span>;
}

const facts = [
  { key: 'status', label: 'Status', value: 'Ready', detail: 'into main' },
  { key: 'checks', label: 'Checks', value: '2 failing', detail: 'Vercel' },
  { key: 'reviewers', label: 'Reviewers', value: 'Waiting on you' },
];

it('holds a quiet line for a late detail side by side, and on a phone ends no card on an empty band', () => {
  const wide = mountThroughReactNativeWeb(<HappierFactStrip facts={facts} Text={RoleText} ruleColor="#ccc" layout="columns" divided reserveDetail />);
  const phone = mountThroughReactNativeWeb(<HappierFactStrip facts={facts} Text={RoleText} ruleColor="#ccc" layout="columns" divided reserveDetail narrow />);
  try {
    expect(wide.container.querySelectorAll('[data-role="detail"]')).toHaveLength(3);
    expect(phone.container.querySelectorAll('[data-role="detail"]')).toHaveLength(2);
  } finally { wide.unmount(); phone.unmount(); }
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
