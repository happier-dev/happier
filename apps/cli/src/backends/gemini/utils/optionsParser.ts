import { isMarkdownCodeBlock, parseMarkdownSyntax } from '@happier-dev/protocol/markdown';

const openingOptionsTag = /<options>/i;

function proseSpans(text: string): { start: number; prose: string }[] {
  // The XML tags are Happier markup. Hide them from Markdown's raw HTML block
  // parser while retaining offsets into the original response.
  const markdown = text.replace(/<(\/?options?>)/gi, 'x$1');
  const spans: { start: number; prose: string }[] = [];
  let start = 0;
  let cursor = 0;
  let prose = '';
  parseMarkdownSyntax(markdown).iterate({
    enter(node) {
      if (isMarkdownCodeBlock(node)) {
        if (node.from > start) spans.push({ start, prose: prose + text.slice(cursor, node.from) });
        start = cursor = node.to;
        prose = '';
        return false;
      }
      if (node.name === 'InlineCode') {
        // Inline code may occur inside a choice label. Only its markup is inert.
        prose += text.slice(cursor, node.from) + text.slice(node.from, node.to).replace(/</g, 'x');
        cursor = node.to;
        return false;
      }
      return true;
    },
  });
  if (start < text.length) spans.push({ start, prose: prose + text.slice(cursor) });
  return spans;
}

export function hasIncompleteOptions(text: string): boolean {
  if (!openingOptionsTag.test(text)) return false;
  for (const { prose } of proseSpans(text)) {
    if (openingOptionsTag.test(prose) && !/<\/options>/i.test(prose)) return true;
  }
  return false;
}

export function parseOptionsFromText(text: string): { text: string; options: string[] } {
  // Leading indentation is significant in Markdown code blocks.
  if (!openingOptionsTag.test(text)) return { text: text.trimEnd(), options: [] };
  for (const { start, prose } of proseSpans(text)) {
    const block = /<options>([\s\S]*?)<\/options>/i.exec(prose);
    if (!block) continue;

    const index = start + block.index;
    const bodyStart = index + '<options>'.length;
    const options: string[] = [];
    for (const option of block[1].matchAll(/<option>(.*?)<\/option>/gi)) {
      const valueStart = bodyStart + option.index + '<option>'.length;
      const value = text.slice(valueStart, valueStart + option[1].length).trim();
      if (value) options.push(value);
    }
    return {
      text: (text.slice(0, index) + text.slice(index + block[0].length)).trimEnd(),
      options,
    };
  }
  return { text: text.trimEnd(), options: [] };
}

export function formatOptionsXml(options: string[]): string {
  if (options.length === 0) {
    return '';
  }
  return '\n<options>\n' + options.map(opt => `    <option>${opt}</option>`).join('\n') + '\n</options>';
}

