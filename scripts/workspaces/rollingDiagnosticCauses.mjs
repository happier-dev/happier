/**
 * One changed type reports an error at every use. Group rows by the reason TypeScript gives last, which names the
 * property or type that changed, so a report can list causes instead of uses.
 */
export function groupDiagnosticCauses(rows) {
  const groups = new Map();
  for (const row of rows) {
    const { key, label } = diagnosticCause(row);
    if (!groups.has(key)) groups.set(key, { label, rows: [] });
    groups.get(key).rows.push(row);
  }
  return [...groups.values()].sort((a, b) => b.rows.length - a.rows.length);
}

const shorten = (text, length) => text.length > length ? `${text.slice(0, length - 3)}...` : text;

function diagnosticCause(row) {
  if ([6305, 6307, 7056].includes(row.code)) return { key: `TS${row.code}`, label: {
    6305: 'declarations of a referenced project were not built',
    6307: 'a file is missing from the project file list',
    7056: 'an inferred type is too large to write out',
  }[row.code] };
  const text = row.text.replace(/\/\S*?\/(?=(?:apps|packages|node_modules)\/)/gu, '');
  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  const reason = lines.at(-1) ?? '';
  const property = /Property '([^']+)' (?:does not exist|is missing)|and '([^']+)' does not exist in type|Cannot find name '([^']+)'/u.exec(reason)
    ?? /Property '([^']+)' (?:does not exist|is missing)|and '([^']+)' does not exist in type|Cannot find name '([^']+)'/u.exec(lines[0] ?? '');
  const name = property?.slice(1).find(Boolean);
  if (name) {
    const missing = /is missing/u.test(property[0]);
    return { key: `${missing ? 'required' : 'unknown'} ${name}`, label: `${missing ? 'required property' : 'unknown name'} '${name}'` };
  }
  // A short reason ("string" against "undefined") says nothing about the changed type. Keep those to one file.
  const named = /'(?:[^']*\b[A-Z][A-Za-z]{5,}[^']*|"[^']{4,})'/u.test(reason) || /following properties/u.test(reason);
  // The same value fails against several targets, and its printed type varies only at the end.
  const source = /^(?:Type|Argument of type) '(.{8,50})/u.exec(reason)?.[1] ?? reason.slice(0, 200);
  return { key: named ? source : `${row.file} TS${row.code}`, label: shorten(reason, 110) };
}
