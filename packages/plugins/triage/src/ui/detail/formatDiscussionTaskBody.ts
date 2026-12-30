/** Each quote under its author, then the person's own notes. A message is Markdown already, so its words stay as written. */
export function formatDiscussionTaskBody(
  quotes: readonly Readonly<{ author: string; text: string }>[],
  notes: string,
): string {
  const blocks = quotes.map(({ author, text }) => [
    `**${author.replace(/\s+/gu, ' ').replace(/[\\*_`[\]<>]/gu, '\\$&')}**`, '', ...text.split(/\r\n?|\n/u),
  ].map(line => line === '' ? '>' : `> ${line}`).join('\n'));
  return [...blocks, ...(notes.length === 0 ? [] : [notes])].join('\n\n');
}
