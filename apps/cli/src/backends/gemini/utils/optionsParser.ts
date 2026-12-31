// Match the UI's Markdown fence rules. Keep offsets so removing a real block
// never removes an identical example earlier in the response.
function* proseSpans(text: string) {
  let start = 0;
  let fence: string | undefined;
  for (const line of text.matchAll(/^ {0,3}(`{3,}|~{3,})(.*)$/gm)) {
    const [, marker, info] = line;
    if (fence) {
      if (marker.startsWith(fence) && /^[ \t]*$/.test(info)) {
        fence = undefined;
        start = line.index + line[0].length;
      }
    } else if (marker[0] !== '`' || !info.includes('`')) {
      yield { start, prose: text.slice(start, line.index) };
      fence = marker;
    }
  }
  if (!fence) yield { start, prose: text.slice(start) };
}

export function hasIncompleteOptions(text: string): boolean {
  for (const { prose } of proseSpans(text)) {
    if (/<options>/i.test(prose) && !/<\/options>/i.test(prose)) return true;
  }
  return false;
}

export function parseOptionsFromText(text: string): { text: string; options: string[] } {
  for (const { start, prose } of proseSpans(text)) {
    const block = /<options>([\s\S]*?)<\/options>/i.exec(prose);
    if (!block) continue;

    const options: string[] = [];
    for (const [, value] of block[1].matchAll(/<option>(.*?)<\/option>/gi)) {
      if (value.trim()) options.push(value.trim());
    }
    const index = start + block.index;
    return {
      text: (text.slice(0, index) + text.slice(index + block[0].length)).trim(),
      options,
    };
  }
  return { text: text.trim(), options: [] };
}

export function formatOptionsXml(options: string[]): string {
  if (options.length === 0) {
    return '';
  }
  return '\n<options>\n' + options.map(opt => `    <option>${opt}</option>`).join('\n') + '\n</options>';
}

