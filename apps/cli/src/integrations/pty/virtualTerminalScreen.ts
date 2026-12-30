import stringWidth from 'string-width';

export type VirtualTerminalScreen = Readonly<{
  write(data: string): void;
  capture(): Readonly<{ text: string; cursor: Readonly<{ x: number; y: number }> }>;
  resize(cols: number, rows: number): void;
  displayModes(): ReadonlyMap<string, boolean>;
}>;

// These DEC private modes change the local viewer's input or visible shell state.
const VIEWER_MODES = new Set(['1', '25', '1000', '1002', '1003', '1004', '1005', '1006', '1015', '1047', '1049', '2004', '2031']);

type ParserState =
  | { kind: 'normal' }
  | { kind: 'escape' }
  | { kind: 'escapeIntermediate' }
  | { kind: 'controlString' }
  | { kind: 'csi'; buffer: string }
  | { kind: 'osc'; buffer: string; sawEscape: boolean };

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function blankLine(cols: number): string[] {
  return Array.from({ length: cols }, () => ' ');
}

function parsePositiveInt(value: string | undefined, fallback: number): number {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseCsiParams(buffer: string): { privateMarker: string; params: string[]; final: string; isPlain: boolean } | null {
  if (buffer.length === 0) return null;
  const final = buffer[buffer.length - 1] ?? '';
  const body = buffer.slice(0, -1);
  const privateMarker = body.match(/^[?<>=!]+/)?.[0] ?? '';
  const paramsBody = privateMarker ? body.slice(privateMarker.length) : body;
  return {
    privateMarker,
    params: paramsBody.length > 0 ? paramsBody.split(';') : [],
    final,
    isPlain: /^[\d;]*$/.test(body),
  };
}

export function createVirtualTerminalScreen(params?: Readonly<{ cols?: number; rows?: number }>): VirtualTerminalScreen {
  let cols = Math.max(2, Math.trunc(params?.cols ?? 120));
  let rows = Math.max(2, Math.trunc(params?.rows ?? 40));
  let lines = Array.from({ length: rows }, () => blankLine(cols));
  let cursorRow = 0;
  let cursorCol = 0;
  let state: ParserState = { kind: 'normal' };
  let savedCursor: { row: number; col: number } | null = null;
  let lastGlyph: { text: string; width: number } | null = null;
  // Rows set by DECSTBM; null means the whole screen.
  let scrollRegion: { top: number; bottom: number } | null = null;
  const displayModes = new Map<string, boolean>();
  // Main screen kept while the alternate screen (1047/1049) is active; Claude's
  // fullscreen renderer enters it at startup and leaves it on exit.
  let mainScreen: {
    lines: string[][];
    cursorRow: number;
    cursorCol: number;
    scrollRegion: { top: number; bottom: number } | null;
  } | null = null;

  const saveCursor = (): void => {
    savedCursor = { row: cursorRow, col: cursorCol };
  };

  const restoreCursor = (): void => {
    cursorRow = clamp(savedCursor?.row ?? 0, 0, rows - 1);
    cursorCol = clamp(savedCursor?.col ?? 0, 0, cols - 1);
  };

  const setAlternateScreen = (enabled: boolean): void => {
    if (enabled && !mainScreen) {
      mainScreen = { lines, cursorRow, cursorCol, scrollRegion };
      scrollRegion = null;
      clearAll();
    } else if (!enabled && mainScreen) {
      lines = mainScreen.lines;
      cursorRow = clamp(mainScreen.cursorRow, 0, rows - 1);
      cursorCol = clamp(mainScreen.cursorCol, 0, cols - 1);
      scrollRegion = mainScreen.scrollRegion;
      mainScreen = null;
    }
  };

  const clearAll = (): void => {
    lines = Array.from({ length: rows }, () => blankLine(cols));
    cursorRow = 0;
    cursorCol = 0;
  };

  const clearLineRange = (row: number, startCol: number, endCol: number): void => {
    const line = lines[row];
    if (!line) return;
    let start = Math.max(0, startCol);
    let end = Math.min(cols - 1, endCol);
    if (start > end) return;
    // An empty cell continues the wide character immediately to its left.
    if (line[start] === '') start -= 1;
    if (line[end + 1] === '') end += 1;
    for (let col = start; col <= end; col += 1) {
      line[col] = ' ';
    }
  };

  const clearDisplayFromCursor = (): void => {
    clearLineRange(cursorRow, cursorCol, cols - 1);
    for (let row = cursorRow + 1; row < rows; row += 1) {
      clearLineRange(row, 0, cols - 1);
    }
  };

  const clearDisplayToCursor = (): void => {
    for (let row = 0; row < cursorRow; row += 1) {
      clearLineRange(row, 0, cols - 1);
    }
    clearLineRange(cursorRow, 0, cursorCol);
  };

  const newline = (): void => {
    const { top, bottom } = scrollRegion ?? { top: 0, bottom: rows - 1 };
    if (cursorRow === bottom) {
      lines.splice(top, 1);
      lines.splice(bottom, 0, blankLine(cols));
    } else if (cursorRow < rows - 1) {
      cursorRow += 1;
    }
  };

  const placeGlyph = (text: string, width: number): void => {
    if (cursorCol + width > cols) {
      cursorCol = 0;
      newline();
    }
    clearLineRange(cursorRow, cursorCol, cursorCol + width - 1);
    lines[cursorRow]![cursorCol] = text;
    if (width === 2) lines[cursorRow]![cursorCol + 1] = '';
    cursorCol += width;
    lastGlyph = { text, width };
  };

  const repeatLastGlyph = (count: number): void => {
    if (!lastGlyph) return;
    const { text, width } = lastGlyph;
    // A wide glyph can leave the last column untouched, so old rows must also scroll out.
    // After that, another full row of the same glyph changes nothing.
    const perRow = Math.floor(cols / width);
    const replacesScreen = (2 * rows + 1) * perRow;
    const needed = count > replacesScreen ? replacesScreen + ((count - replacesScreen) % perRow) : count;
    for (let index = 0; index < needed; index += 1) placeGlyph(text, width);
  };

  const writePrintable = (char: string, widths: Map<string, number>): void => {
    let width = 1;
    if (char.charCodeAt(0) >= 0x7f) {
      width = widths.get(char) ?? stringWidth(char);
      widths.set(char, width);
    }
    if (width === 0 || (width === 2 && /\p{Emoji_Modifier}/u.test(char))) {
      const line = lines[cursorRow]!;
      let baseCol = cursorCol - 1;
      if (line[baseCol] === '') baseCol -= 1;
      const base = line[baseCol] ?? '';
      if (baseCol >= 0 && (width === 0 || /^\p{Emoji_Modifier_Base}\p{Mark}*$/u.test(base))) {
        const glyph = base + char;
        // Presentation marks can widen an already printed glyph. Keep it on
        // its row and clip occupancy to the viewport rather than reflowing.
        const fullWidth = stringWidth(glyph);
        const glyphWidth = Math.min(fullWidth, cols - baseCol);
        clearLineRange(cursorRow, baseCol, baseCol + glyphWidth - 1);
        line[baseCol] = glyph;
        if (glyphWidth === 2) line[baseCol + 1] = '';
        cursorCol = baseCol + glyphWidth;
        lastGlyph = { text: glyph, width: fullWidth };
        return;
      }
      if (width === 0) return;
    }
    placeGlyph(char, width);
  };

  const handleCsi = (buffer: string): void => {
    const parsed = parseCsiParams(buffer);
    if (!parsed) return;
    // Private markers and intermediates identify different commands with these final bytes.
    if (!parsed.isPlain && 'LMbr'.includes(parsed.final)) return;
    const first = parsePositiveInt(parsed.params[0], 1);
    switch (parsed.final) {
      case 'A':
        cursorRow = clamp(cursorRow - first, 0, rows - 1);
        break;
      case 'B':
        cursorRow = clamp(cursorRow + first, 0, rows - 1);
        break;
      case 'C':
        cursorCol = clamp(cursorCol + first, 0, cols - 1);
        break;
      case 'D':
        cursorCol = clamp(cursorCol - first, 0, cols - 1);
        break;
      case 'G':
        cursorCol = clamp(first - 1, 0, cols - 1);
        break;
      case 'H':
      case 'f': {
        const row = parsePositiveInt(parsed.params[0], 1);
        const col = parsePositiveInt(parsed.params[1], 1);
        cursorRow = clamp(row - 1, 0, rows - 1);
        cursorCol = clamp(col - 1, 0, cols - 1);
        break;
      }
      case 'J': {
        const mode = Number.parseInt(parsed.params[0] ?? '0', 10);
        if (mode === 2 || mode === 3) {
          clearAll();
        } else if (mode === 1) {
          clearDisplayToCursor();
        } else {
          clearDisplayFromCursor();
        }
        break;
      }
      case 'K': {
        const mode = Number.parseInt(parsed.params[0] ?? '0', 10);
        if (mode === 2) clearLineRange(cursorRow, 0, cols - 1);
        else if (mode === 1) clearLineRange(cursorRow, 0, cursorCol);
        else clearLineRange(cursorRow, cursorCol, cols - 1);
        break;
      }
      // Claude scrolls and draws rules with the next three when the terminal supports them.
      case 'L':
      case 'M': {
        const { top, bottom } = scrollRegion ?? { top: 0, bottom: rows - 1 };
        if (cursorRow < top || cursorRow > bottom) break;
        const count = Math.min(first, bottom - cursorRow + 1);
        const blanks = Array.from({ length: count }, () => blankLine(cols));
        if (parsed.final === 'L') {
          lines.splice(bottom - count + 1, count);
          lines.splice(cursorRow, 0, ...blanks);
        } else {
          lines.splice(cursorRow, count);
          lines.splice(bottom - count + 1, 0, ...blanks);
        }
        cursorCol = 0;
        break;
      }
      case 'b':
        repeatLastGlyph(first);
        break;
      case 'r': {
        // DECSTBM sets the region for line operations, line feeds and autowrap, and homes the cursor.
        const bottom = Math.min(parsePositiveInt(parsed.params[1], rows), rows) - 1;
        if (first - 1 >= bottom) break;
        scrollRegion = { top: first - 1, bottom };
        cursorRow = 0;
        cursorCol = 0;
        break;
      }
      case 'h':
      case 'l':
        if (parsed.privateMarker.includes('?')) {
          const enabled = parsed.final === 'h';
          for (const mode of parsed.params) {
            if (VIEWER_MODES.has(mode)) displayModes.set(mode, enabled);
            if (mode === '1049' || mode === '1047') setAlternateScreen(enabled);
          }
        }
        break;
    }
  };

  const handleNormalChar = (char: string, widths: Map<string, number>): void => {
    if (char === '\u001b') {
      state = { kind: 'escape' };
      return;
    }
    if (char === '\r') {
      cursorCol = 0;
      return;
    }
    if (char === '\n') {
      newline();
      return;
    }
    if (char === '\b') {
      cursorCol = clamp(cursorCol - 1, 0, cols - 1);
      return;
    }
    if (char === '\t') {
      cursorCol = clamp(cursorCol + (8 - (cursorCol % 8)), 0, cols - 1);
      return;
    }
    const code = char.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) {
      writePrintable(char, widths);
    }
  };

  return {
    write(data: string): void {
      // Terminal redraws repeat border glyphs; measure each distinct character
      // once per chunk without retaining an ever-growing session cache.
      const widths = new Map<string, number>();
      for (const char of String(data ?? '')) {
        if (state.kind === 'normal') {
          handleNormalChar(char, widths);
          continue;
        }
        if (state.kind === 'escape') {
          if (char === '[') {
            state = { kind: 'csi', buffer: '' };
          } else if (char === ']') {
            state = { kind: 'osc', buffer: '', sawEscape: false };
          } else if (char === 'P' || char === 'X' || char === '^' || char === '_') {
            // DCS, SOS, PM and APC carry data, not text; Claude sends image thumbnails this way.
            state = { kind: 'controlString' };
          } else if (char === 'c') {
            displayModes.clear();
            mainScreen = null;
            savedCursor = null;
            lastGlyph = null;
            scrollRegion = null;
            clearAll();
            state = { kind: 'normal' };
          } else if (char >= ' ' && char <= '/') {
            // Intermediate bytes (charset designations such as ESC ( B) run to a final byte.
            state = { kind: 'escapeIntermediate' };
          } else {
            if (char === '7') saveCursor();
            else if (char === '8') restoreCursor();
            state = { kind: 'normal' };
          }
          continue;
        }
        if (state.kind === 'controlString') {
          // ESC ends the string, either as its terminator (ESC \) or as the next sequence.
          if (char === '\u001b') state = { kind: 'escape' };
          else if (char === '\u009c' || char === '\u0018' || char === '\u001a') state = { kind: 'normal' };
          continue;
        }
        if (state.kind === 'escapeIntermediate') {
          if (char === '\u001b') state = { kind: 'escape' };
          else if (char < ' ' || char > '/') state = { kind: 'normal' };
          continue;
        }
        if (state.kind === 'osc') {
          if (char === '\u0007' || (state.sawEscape && char === '\\')) {
            state = { kind: 'normal' };
            continue;
          }
          state = { kind: 'osc', buffer: '', sawEscape: char === '\u001b' };
          continue;
        }
        const nextBuffer = `${state.buffer}${char}`;
        if (/[@-~]/.test(char)) {
          handleCsi(nextBuffer);
          state = { kind: 'normal' };
        } else {
          state = { kind: 'csi', buffer: nextBuffer };
        }
      }
    },
    capture() {
      const rendered = lines.map((line) => line.join('').replace(/\s+$/u, ''));
      while (rendered.length > 0 && rendered[rendered.length - 1] === '') {
        rendered.pop();
      }
      return {
        text: rendered.join('\n'),
        cursor: { x: cursorCol, y: cursorRow },
      };
    },
    displayModes: () => displayModes,
    resize(nextCols: number, nextRows: number): void {
      const safeCols = Math.max(2, Math.trunc(nextCols));
      const safeRows = Math.max(2, Math.trunc(nextRows));
      if (safeCols === cols && safeRows === rows) return;
      const resizeLines = (source: string[][]): string[][] => Array.from({ length: safeRows }, (_, row) => {
        const existing = source[row] ?? [];
        const line = Array.from({ length: safeCols }, (_, col) => existing[col] ?? ' ');
        if (existing[safeCols] === '') line[safeCols - 1] = ' ';
        return line;
      });
      cols = safeCols;
      rows = safeRows;
      scrollRegion = null;
      lines = resizeLines(lines);
      if (mainScreen) mainScreen = { ...mainScreen, lines: resizeLines(mainScreen.lines), scrollRegion: null };
      cursorRow = clamp(cursorRow, 0, rows - 1);
      cursorCol = clamp(cursorCol, 0, cols - 1);
    },
  };
}
