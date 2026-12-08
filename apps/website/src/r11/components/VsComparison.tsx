import type { ReactNode } from 'react';

/** Renders `backtick` runs in a comparison sentence as inline code. */
export function Ticks({ text }: { text: string }) {
  const parts = text.split('`');
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <code
            key={index}
            className="mono"
            style={{
              fontSize: '0.9em',
              padding: '1px 5px',
              borderRadius: 5,
              background: 'var(--fill-2)',
              color: 'var(--fg)',
            }}
          >
            {part}
          </code>
        ) : (
          part
        ),
      )}
    </>
  );
}

export type VsComparisonRow = {
  id: string;
  capability: string;
  them: string;
  happier: string;
};

/**
 * The comparison pages' "Will it run in your setup?" table: one fact per row, the other product's documented answer,
 * then Happier's. Styles live in editorial.css (`.ed-vt`); on phones each fact heads its row and the two answers sit
 * side by side under the column names, so both columns stay on screen.
 */
export function VsComparisonTable({
  caption,
  head,
  rows,
}: {
  caption: ReactNode;
  head: readonly [ReactNode, ReactNode, ReactNode];
  rows: readonly VsComparisonRow[];
}) {
  return (
    <div className="ed-vt">
      <table>
        <caption>{caption}</caption>
        <thead>
          <tr>
            <th scope="col">{head[0]}</th>
            <th scope="col">{head[1]}</th>
            <th scope="col">{head[2]}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">{row.capability}</th>
              <td>
                <Ticks text={row.them} />
              </td>
              <td>
                <Ticks text={row.happier} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
