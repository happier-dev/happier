import stringWidth from 'string-width';

const graphemes = new Intl.Segmenter();

function takeStart(segments: Intl.Segments, width: number): string {
  let text = '';
  for (const { segment } of segments) {
    width -= stringWidth(segment);
    if (width < 0) break;
    text += segment;
  }
  return text;
}

function takeEnd(segments: Intl.Segments, end: number, width: number): string {
  let text = '';
  while (end > 0) {
    const part = segments.containing(end - 1);
    if (!part) break;
    width -= stringWidth(part.segment);
    if (width < 0) break;
    text = part.segment + text;
    end = part.index;
  }
  return text;
}

export function truncateEnd(value: string, width: number): string {
  const text = String(value ?? '');
  if (width <= 0) return '';
  if (stringWidth(text) <= width) return text;
  const segments = graphemes.segment(text);
  if (width <= 1) return takeStart(segments, width);
  return takeStart(segments, width - 1) + '…';
}

export function truncateMiddle(value: string, width: number): string {
  const text = String(value ?? '');
  if (width <= 0) return '';
  if (stringWidth(text) <= width) return text;
  const segments = graphemes.segment(text);
  if (width <= 3) return takeStart(segments, width);
  const remaining = width - 1;
  const headWidth = Math.floor(remaining * 0.4);
  const tailWidth = remaining - headWidth;
  return `${takeStart(segments, headWidth)}…${takeEnd(segments, text.length, tailWidth)}`;
}

export function padRight(value: string, width: number): string {
  const text = String(value ?? '');
  return text + ' '.repeat(Math.max(0, width - stringWidth(text)));
}

export function padLeft(value: string, width: number): string {
  const text = String(value ?? '');
  return ' '.repeat(Math.max(0, width - stringWidth(text))) + text;
}

export type SessionSelectorColumnLayout = Readonly<{
  indicatorWidth: number;
  titleWidth: number;
  agentWidth: number;
  updatedWidth: number;
  idWidth: number;
  pathWidth: number;
  separatorWidth: number;
}>;

export function resolveSessionSelectorColumnLayout(termWidth: number): SessionSelectorColumnLayout | null {
  const indicatorWidth = 2;
  const agentWidth = 8;
  const updatedWidth = 7;
  const idWidth = 9;
  const separatorWidth = 1;
  const fixedWidths = indicatorWidth + agentWidth + updatedWidth + idWidth;
  const separators = separatorWidth * 5;
  const remaining = termWidth - fixedWidths - separators;
  if (remaining < 20) return null;
  const titleWidth = Math.max(8, Math.floor(remaining * 0.35));
  const pathWidth = Math.max(8, remaining - titleWidth - separatorWidth);
  return {
    indicatorWidth,
    titleWidth,
    agentWidth,
    updatedWidth,
    idWidth,
    pathWidth,
    separatorWidth,
  };
}
