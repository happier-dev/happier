/** The one-line byline written into a task note. */
export function formatDiscussionTaskQuoteAuthor(author: string): string {
  return author.replace(/\s+/gu, ' ');
}

/** Each quote under its author, then the person's own notes. A message is Markdown already, so its words stay as written. */
export function formatDiscussionTaskBody(
  quotes: readonly Readonly<{ author: string; text: string }>[],
  notes: string,
): string {
  const blocks = quotes.map(({ author, text }) => [
    `**${formatDiscussionTaskQuoteAuthor(author).replace(/[\\*_`[\]<>]/gu, '\\$&')}**`, '', ...text.split(/\r\n?|\n/u),
  ].map(line => line === '' ? '>' : `> ${line}`).join('\n'));
  return [...blocks, ...(notes.length === 0 ? [] : [notes])].join('\n\n');
}

/** Reads back the quotes `formatDiscussionTaskBody` leads a task with; from the first other block on, the notes are the person's own. */
export function readDiscussionTaskBody(body: string): Readonly<{
  quotes: readonly Readonly<{ author: string; text: string }>[];
  notes: string;
}> {
  const quotes: { author: string; text: string }[] = [];
  let rest = body;
  for (;;) {
    const block = /^> \*\*(.+)\*\*\n>\n((?:>.*(?:\n|$))+)\n*/u.exec(rest);
    if (block === null) return { quotes, notes: rest };
    quotes.push({ author: block[1]!.replace(/\\([\\*_`[\]<>])/gu, '$1'),
      text: block[2]!.trimEnd().split('\n').map(line => line.replace(/^> ?/u, '')).join('\n') });
    rest = rest.slice(block[0].length);
  }
}
