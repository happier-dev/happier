import { isMarkdownCodeBlock, parseMarkdownSyntax } from '@happier-dev/protocol/markdown';

const openingOptionsTag = /<options>/i;

function proseSpans(text: string): { start: number; prose: string }[] {
  // The XML tags are Happier markup. Hide them from Markdown's raw HTML block
  // parser while retaining offsets into the original response.
  const markdown = text.replace(/<(\/?options?>)/gi, 'x$1');
  const spans: { start: number; prose: string }[] = [];
  let start = 0;
  parseMarkdownSyntax(markdown).iterate({
    enter(node) {
      if (!isMarkdownCodeBlock(node) && node.name !== 'InlineCode') return;
      if (node.from > start) spans.push({ start, prose: text.slice(start, node.from) });
      start = node.to;
      return false;
    },
  });
  if (start < text.length) spans.push({ start, prose: text.slice(start) });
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

    const options: string[] = [];
    for (const [, value] of block[1].matchAll(/<option>(.*?)<\/option>/gi)) {
      if (value.trim()) options.push(value.trim());
    }
    const index = start + block.index;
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

