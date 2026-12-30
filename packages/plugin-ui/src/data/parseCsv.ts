/** The rows of a CSV text (RFC 4180: quoted values, doubled quotes, line breaks inside quotes). Lines without a value are skipped. */
export function parseCsv(text: string, separator = ','): Readonly<{ rows: string[][]; /** False: a quoted value never ends. */ closed: boolean }> {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let fieldStart = 0;
  let quoted = false;
  let usedQuotes = false;
  const finishField = (end: number) => {
    row.push(usedQuotes ? field : text.slice(fieldStart, end));
    field = '';
    usedQuotes = false;
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (quoted) {
      if (char !== '"') field += char;
      else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else quoted = false;
    } else if (char === '"' && !usedQuotes && index === fieldStart) {
      quoted = true;
      usedQuotes = true;
    } else if (char === separator) {
      finishField(index);
      fieldStart = index + 1;
    } else if (char === '\n' || char === '\r') {
      // An empty quoted field is a record. Only skip lines without a field.
      if (row.length || usedQuotes || index !== fieldStart) {
        finishField(index);
        rows.push(row);
        row = [];
      }
      if (char === '\r' && text[index + 1] === '\n') index++;
      fieldStart = index + 1;
    } else if (usedQuotes) {
      field += char;
    }
  }
  if (usedQuotes || fieldStart < text.length || row.length) {
    finishField(text.length);
    rows.push(row);
  }
  return { rows, closed: !quoted };
}
