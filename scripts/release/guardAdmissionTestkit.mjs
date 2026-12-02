// Conservative Boolean proof for GitHub workflow admission contracts.
export function everyTruthyPathRequires(expression, requiredAtom) {
  let text = String(expression).replace(/^\s*\$\{\{|\}\}\s*$/g, '').trim();
  if (requiredAtom(text)) return true;
  const split = (operator) => {
    let depth = 0;
    let quote = null;
    const parts = [];
    let start = 0;
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (quote) {
        if (character === quote && text[index + 1] === quote) { index += 1; continue; }
        if (character === quote) quote = null;
        continue;
      }
      if (character === "'" || character === '"') { quote = character; continue; }
      if (character === '(') depth += 1;
      if (character === ')') depth -= 1;
      if (depth === 0 && text.slice(index, index + operator.length) === operator) {
        parts.push(text.slice(start, index));
        start = index + operator.length;
        index += operator.length - 1;
      }
    }
    parts.push(text.slice(start));
    return parts;
  };
  for (const [operator, combine] of [['||', 'every'], ['&&', 'some']]) {
    const parts = split(operator);
    if (parts.length > 1) return parts[combine]((part) => everyTruthyPathRequires(part, requiredAtom));
  }
  if (text.startsWith('(') && text.endsWith(')')) {
    text = text.slice(1, -1);
    return everyTruthyPathRequires(text, requiredAtom);
  }
  return requiredAtom(text);
}
