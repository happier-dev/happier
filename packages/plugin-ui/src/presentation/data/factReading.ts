import { isValidElement, type ReactNode } from 'react';

/** Read authored inline detail without turning a React element into "[object Object]". */
function readInlineText(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(readInlineText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return readInlineText(node.props.children);
  return '';
}

/** A metric and a fact strip read the same label, value and quiet qualifications. */
export function describeHappierDataFact(label: string, value: string, ...details: readonly ReactNode[]): string {
  return [`${label}: ${value}`, ...details.map(readInlineText)].filter(Boolean).join(', ');
}
