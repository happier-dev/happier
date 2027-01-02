import type { PieceGroup } from './pieceGroup.js';

/** One piece as the picture draws it: one Task, item or named part. */
export type PiecePictureMark = Readonly<{
  key: string;
  /** `unread`: outside this job, and nobody here can read its state. `new` and `gone`: what a proposed change adds or drops. */
  state: PieceGroup | 'unread' | 'new' | 'gone';
  /** Its step inside its group: pieces that can be done side by side share one. */
  step: number;
  /** How far work on it is, of one: how full it is drawn while somebody works. Left out where nobody counted its steps. */
  level?: number;
  /** Not a part of the job, only waited for: drawn round. */
  outside?: boolean;
  /** Not a piece at all: an agent, where nobody wrote a list of pieces. Drawn round, smaller and with more air. */
  agent?: boolean;
}>;

export type PiecePictureBox = Readonly<{ key: string; x: number; y: number; size: number; mark: PiecePictureMark }>;
export type PiecePictureSpan = Readonly<{ key: string; x: number; width: number; y: number; height: number }>;
export type PiecePictureLayout = Readonly<{
  width: number;
  height: number;
  boxes: readonly PiecePictureBox[];
  /** The ground each group stands on (its row where the picture is narrow). */
  spans: readonly PiecePictureSpan[];
}>;

const GAP = 3;
const GROUP_GAP = 22;
const MARK_MIN = 2;
const MARK_MAX = 24;
const COLUMN_MAX = 9;
/** Groups beside each other begin with columns this high and grow only where the width runs out. */
const GROUP_ROWS_MIN = 4;
const AGENT_MARK = 19;
const AGENT_GAP = 8;
/** Beside the chat and on a phone. */
const AGENT_NARROW = { size: 14, gap: 6 } as const;
const PIECE_NARROW = { size: 19, gap: 4 } as const;
const BLOCK_COLUMNS = 5;
/** From this many pieces on, one group is small enough to be seen with what stands under it (lab s=7, a Run's items). */
const MANY_PIECES = 100;
const MANY_NARROW = { size: 14, gap: 4 } as const;
/** An empty or tiny group still has room for its name. */
const GROUP_COLUMNS_MIN = 3;
/** The room a group's name takes, by its length: a short one leaves its share to a long one ("Understand"). */
const GROUP_NAME_PX = 72;
const GROUP_NAME_MIN_PX = 56;
const GROUP_NAME_MAX_PX = 84;
const GROUP_NAME_LETTER_PX = 8.4;
const ROW_GAP = 2.5;
const ROW_MARK_MAX = 11.5;
const ROW_MARK_MIN = 7;
const ROW_LINES = 3;
export const PIECE_PICTURE_ROW_LABEL_PX = 112;
export const PIECE_PICTURE_ROW_PADDING_PX = 7;
export const PIECE_PICTURE_ROW_MIN_PX = 54;
/** Each by itself (a folder's Sessions): large while they fill a line or two, and beyond that as large as any other piece. */
const EACH_WIDE = { size: 38, gap: 13 } as const;
const EACH_NARROW = { size: 23, gap: 8 } as const;
const EACH_LINES = 2;
/** Beside each other in time: two marks to a line for an hour, five for a day, and more where many came at once. */
const TIME_MARKS = {
  hours: { columns: 2, wide: { size: 24, gap: 5 }, narrow: { size: 22, gap: 5 } },
  days: { columns: 5, wide: { size: 17, gap: 4 }, narrow: { size: 10, gap: 2 } },
} as const;
const TIME_HEIGHT = 82;
const TIME_GROUP_GAP = 22;
const TIME_GROUP_GAP_NARROW = 10;
/** On a phone the hours use the line, without drifting apart where there are only a few. */
const TIME_SPREAD_MAX = 24;
/** The room a time takes under its marks. Marks smaller than this size no longer wait for it. */
const TIME_NAME_PX = 36;
const TIME_NAMED_MARK_MIN = 12;
const OPEN_COLUMNS = 10;
const OPEN_GAP = 5;
/** Beside a group's name. */
const MINI_MARK = 4;
const MINI_GAP = 1.5;
const MINI_ROW_GAP = 1;
const OPEN_MARK_MAX = 34;
/** A group that is the whole picture stays about this much of its width high, so what stands under it is seen too. */
const OPEN_HEIGHT = 0.7;
/** An opened group's marks beside the others'. */
const OPEN_WEIGHT = 2;

type Group = Readonly<{ key: string; title?: string; marks: readonly PiecePictureMark[] }>;

/** A column fills from the ground: what is finished, then what moves, then what asks or can begin, and what waits on top. */
const GROUND: Readonly<Record<PiecePictureMark['state'], number>> = {
  done: 0, canceled: 1, ready_for_review: 2, working: 3, stopped: 4, failed: 5, needs_you: 6, can_start: 7, waiting: 8, unread: 9, new: 10, gone: 11,
};

/** The pieces of each step from the ground up, steps in the order they can be done. */
function sortPieceSteps(marks: readonly PiecePictureMark[]): PiecePictureMark[][] {
  const steps = new Map<number, PiecePictureMark[]>();
  for (const mark of marks) {
    const step = steps.get(mark.step);
    if (step === undefined) steps.set(mark.step, [mark]);
    else step.push(mark);
  }
  return [...steps].sort(([left], [right]) => left - right)
    .map(([, step]) => step.sort((left, right) => GROUND[left.state] - GROUND[right.state]));
}

/** Columns in the order the pieces can be done; a step too high for one column is folded into several. */
export function stackPieceColumns(marks: readonly PiecePictureMark[], max = COLUMN_MAX): PiecePictureMark[][] {
  return sortPieceSteps(marks).flatMap((pieces) => {
    const columns = Math.ceil(pieces.length / max);
    return Array.from({ length: columns }, (_, column) => pieces.filter((_piece, index) => index % columns === column));
  });
}

/**
 * Small, beside a group's name: the same columns with a mark's size and gap fixed. It is read as a shape, never pressed.
 * `within` keeps it to a row's height: its marks shrink until the highest column fits.
 */
export function layoutPiecePictureMini(marks: readonly PiecePictureMark[], within?: number): Omit<PiecePictureLayout, 'spans'> {
  const columns = stackPieceColumns(marks);
  const rows = Math.max(1, ...columns.map(column => column.length));
  const gap = within === undefined ? MINI_GAP : MINI_ROW_GAP;
  const size = within === undefined ? MINI_MARK : Math.min(MINI_MARK, within / rows - gap);
  const step = size + gap;
  const height = within ?? rows * step - gap;
  return { width: Math.max(1, columns.length) * step - gap, height, boxes: columns.flatMap((column, at) => column.map((mark, row) => ({
    key: mark.key, x: at * step, y: height - row * step - size, size, mark,
  }))) };
}

/** Pieces with nothing before or beside them lie along the width; only what doesn't fit there is stacked. */
function readColumnMax(groups: readonly Group[], width: number): number {
  if (groups.some(({ marks }) => marks.some(mark => mark.step !== marks[0]!.step))) return COLUMN_MAX;
  if (groups.length > 1) {
    const room = width - GROUP_GAP * (groups.length - 1);
    for (let rows = GROUP_ROWS_MIN; rows < COLUMN_MAX; rows += 1) {
      const columns = groups.reduce((sum, group) => sum + Math.max(GROUP_COLUMNS_MIN, Math.ceil(group.marks.length / rows)), 0);
      if (columns * (MARK_MAX + GAP) <= room) return rows;
    }
    return COLUMN_MAX;
  }
  const marks = groups[0]?.marks ?? [];
  if (marks.length === 0) return COLUMN_MAX;
  return Math.min(COLUMN_MAX, Math.ceil(marks.length / Math.max(1, Math.floor((width + GAP) / (MARK_MAX + GAP)))));
}

/** Agents lie in one row; only where their marks would run into each other they take another. */
function readAgentRows(groups: readonly Group[], width: number): number {
  for (let rows = 1; rows < COLUMN_MAX; rows += 1) {
    const columns = groups.reduce((sum, group) => sum + Math.max(GROUP_COLUMNS_MIN, Math.ceil(group.marks.length / rows)), 0);
    if (columns * (AGENT_MARK + GAP) <= width) return rows;
  }
  return COLUMN_MAX;
}

function readNameRoom({ title }: Group): number {
  return title === undefined ? GROUP_NAME_PX : Math.min(GROUP_NAME_MAX_PX, Math.max(GROUP_NAME_MIN_PX, title.length * GROUP_NAME_LETTER_PX));
}

/** The size of one column when no group is narrower than its own of the `rooms`: the wide groups give what the short ones lack. */
function fitColumn(units: readonly number[], available: number, rooms: readonly number[], largest: number): number {
  let wide = units.map((_count, index) => index);
  for (;;) {
    const taken = rooms.reduce((sum, room, index) => wide.includes(index) ? sum : sum + room, 0);
    const unit = Math.min(largest, (available - taken) / Math.max(1, wide.reduce((sum, index) => sum + units[index]!, 0)));
    const next = wide.filter(index => units[index]! * unit >= rooms[index]!);
    if (next.length === wide.length || next.length === 0) return unit;
    wide = next;
  }
}

/** Wide: every group stands on its own ground, side by side, columns growing upwards. */
export function layoutPiecePicture(groups: readonly Group[], width: number, openKey?: string): PiecePictureLayout {
  const agents = groups.some(group => group.marks.length > 0) && groups.every(group => group.marks.every(mark => mark.agent === true));
  const markGap = agents ? AGENT_GAP : GAP;
  const columnMax = agents ? readAgentRows(groups, width - GROUP_GAP * (groups.length - 1)) : readColumnMax(groups, width);
  const columns = groups.map(group => stackPieceColumns(group.marks, columnMax));
  const weight = (index: number) => groups[index]!.key === openKey ? OPEN_WEIGHT : 1;
  const units = columns.map((group, index) => Math.max(group.length, GROUP_COLUMNS_MIN) * weight(index));
  const groupGap = Math.min(GROUP_GAP, width / Math.max(1, groups.length));
  const available = width - groupGap * Math.max(0, groups.length - 1);
  // The opened group grows out of the others' room; without one every mark has the same size.
  const largest = openKey !== undefined ? OPEN_MARK_MAX : agents ? AGENT_MARK : MARK_MAX;
  // Many groups share the width before their names do: some of it always stays for the large ones.
  const names = groups.map(readNameRoom);
  const share = Math.min(1, available * 0.87 / Math.max(1, names.reduce((sum, name) => sum + name, 0)));
  const rooms = names.map(name => name * share);
  const unit = fitColumn(units, available, rooms, (largest + markGap) / (openKey === undefined ? 1 : OPEN_WEIGHT));
  const pitches = groups.map((_group, index) => unit * weight(index));
  // Give up the gap first so dense columns keep room for the mark's outline.
  const gaps = pitches.map(pitch => agents ? Math.max(GAP, Math.min(markGap, pitch - AGENT_MARK)) : Math.min(GAP, Math.max(0, pitch - MARK_MIN)));
  const sizes = pitches.map((pitch, index) => pitch - gaps[index]!);
  const height = Math.max(1, ...columns.map((group, index) => Math.max(1, ...group.map(column => column.length)) * pitches[index]! - gaps[index]!));
  // What the marks leave over goes to the names that need more to be read whole.
  const drawn = units.map((count, index) => Math.max(rooms[index]!, unit * count));
  const lacks = groups.map(({ title }, index) => Math.max(0, (title?.length ?? 0) * GROUP_NAME_LETTER_PX - drawn[index]!));
  const spare = Math.max(0, available - drawn.reduce((sum, width) => sum + width, 0));
  const given = Math.min(1, spare / Math.max(1, lacks.reduce((sum, lack) => sum + lack, 0)));
  const boxes: PiecePictureBox[] = [];
  const spans: PiecePictureSpan[] = [];
  let x = 0;
  columns.forEach((group, index) => {
    const spanWidth = drawn[index]! + lacks[index]! * given;
    const size = sizes[index]!;
    spans.push({ key: groups[index]!.key, x, width: spanWidth, y: 0, height });
    group.forEach((column, at) => column.forEach((mark, row) => boxes.push({
      key: mark.key, x: x + at * pitches[index]!, y: height - size - row * pitches[index]!, size, mark,
    })));
    x += spanWidth + groupGap;
  });
  return { width, height, boxes, spans };
}

/** Narrow: one row per group, its name at the left; full columns from the left, what waits longest at the end. */
export function layoutPiecePictureRows(groups: readonly Group[], width: number): PiecePictureLayout {
  const room = Math.max(1, width - PIECE_PICTURE_ROW_LABEL_PX);
  const largest = Math.max(1, ...groups.map(group => group.marks.length));
  const fit = room / Math.ceil(largest / ROW_LINES) - ROW_GAP;
  const size = Math.max(ROW_MARK_MIN, Math.min(ROW_MARK_MAX, fit));
  const lines = Math.max(ROW_LINES, Math.ceil(largest / Math.max(1, Math.floor((room + ROW_GAP) / (size + ROW_GAP)))));
  const boxes: PiecePictureBox[] = [];
  const spans: PiecePictureSpan[] = [];
  let y = 0;
  for (const group of groups) {
    const ordered = sortPieceSteps(group.marks).flat();
    const used = Math.min(lines, Math.max(ROW_LINES, Math.ceil(ordered.length / Math.max(1, Math.floor((room + ROW_GAP) / (size + ROW_GAP))))));
    const drawn = used * (size + ROW_GAP) - ROW_GAP;
    const height = Math.max(PIECE_PICTURE_ROW_MIN_PX, drawn + PIECE_PICTURE_ROW_PADDING_PX * 2);
    const top = y + (height - drawn) / 2;
    spans.push({ key: group.key, x: 0, width, y, height });
    ordered.forEach((mark, index) => boxes.push({
      key: mark.key, x: PIECE_PICTURE_ROW_LABEL_PX + Math.floor(index / used) * (size + ROW_GAP),
      y: top + (index % used) * (size + ROW_GAP), size, mark,
    }));
    y += height;
  }
  return { width, height: y, boxes, spans };
}

/** Narrow: marks beside each other in the order of the job, as many rows as they need. */
export function layoutPiecePictureNarrow(group: Group, width: number): PiecePictureLayout {
  const { size, gap } = group.marks.some(mark => mark.agent === true) ? AGENT_NARROW : group.marks.length < MANY_PIECES ? PIECE_NARROW : MANY_NARROW;
  return layOutLines(group, width, size, gap, Math.max(1, Math.floor((width + gap) / (size + gap))));
}

/** Marks that are no parts of one job: beside each other in the order they are given, so each keeps its place while it moves on. */
export function layoutPiecePictureEach(group: Group, width: number, narrow: boolean): PiecePictureLayout {
  const columnsOf = ({ size, gap }: Readonly<{ size: number; gap: number }>) => Math.max(1, Math.floor((width + gap) / (size + gap)));
  const large = narrow ? EACH_NARROW : EACH_WIDE;
  const { size, gap } = group.marks.length <= columnsOf(large) * EACH_LINES ? large : narrow ? PIECE_NARROW : { size: MARK_MAX, gap: GAP };
  return layOutLines(group, width, size, gap, columnsOf({ size, gap }), group.marks);
}

function layOutLines(group: Group, width: number, size: number, gap: number, columns: number, marks: readonly PiecePictureMark[] = sortPieceSteps(group.marks).flat()): PiecePictureLayout {
  const pitch = size + gap;
  const boxes = marks.map((mark, index) => ({
    key: mark.key, mark, size, x: (index % columns) * pitch, y: Math.floor(index / columns) * pitch,
  }));
  const height = Math.max(1, Math.ceil(boxes.length / columns)) * pitch - gap;
  return { width, height, boxes, spans: [{ key: group.key, x: 0, width, y: 0, height }] };
}

export type PiecePictureTimes = keyof typeof TIME_MARKS;

/** What came in over time: each hour or day on one ground, its marks in the order they came. */
export function layoutPiecePictureTimes(groups: readonly Group[], width: number, times: PiecePictureTimes, narrow: boolean): PiecePictureLayout {
  const { columns: beside, [narrow ? 'narrow' : 'wide']: largest } = TIME_MARKS[times];
  const between = narrow ? TIME_GROUP_GAP_NARROW : TIME_GROUP_GAP;
  const fit = (size: number, high: number) => {
    const gap = Math.min(largest.gap, size / 4);
    const pitch = size + gap;
    const rows = Math.max(1, Math.floor((high + gap) / pitch));
    const columns = groups.map(({ marks }) => Math.max(Math.min(beside, marks.length), Math.ceil(marks.length / rows)));
    const room = size < TIME_NAMED_MARK_MIN && size < largest.size ? 0 : TIME_NAME_PX;
    const rooms = columns.map(count => Math.max(room, count * pitch - gap));
    const apart = Math.min(between, size);
    return { size, gap, pitch, columns, rooms, apart, total: rooms.reduce((sum, own) => sum + own, apart * Math.max(0, groups.length - 1)) };
  };
  let high = TIME_HEIGHT;
  let drawn = fit(largest.size, high);
  // First smaller, then higher: nothing that came in is left out.
  while (drawn.total > width && high < width * TIME_HEIGHT) {
    if (drawn.size > MARK_MIN) drawn = fit(drawn.size - 1, high);
    else { high *= 2; drawn = fit(MARK_MIN, high); }
  }
  const { size, gap, pitch, columns, rooms } = drawn;
  const apart = drawn.apart + (narrow ? Math.min(TIME_SPREAD_MAX, Math.max(0, width - drawn.total) / Math.max(1, groups.length - 1)) : 0);
  const lines = groups.map(({ marks }, index) => Math.ceil(marks.length / Math.max(1, columns[index]!)));
  const height = Math.max(1, Math.max(1, ...lines) * pitch - gap);
  const boxes: PiecePictureBox[] = [];
  const spans: PiecePictureSpan[] = [];
  let x = 0;
  groups.forEach((group, index) => {
    const room = rooms[index]!;
    const count = columns[index]!;
    const left = x + (room - count * pitch + gap) / 2;
    const top = height - lines[index]! * pitch + gap;
    spans.push({ key: group.key, x, width: room, y: 0, height });
    group.marks.forEach((mark, at) => boxes.push({ key: mark.key, x: left + (at % count) * pitch, y: top + Math.floor(at / count) * pitch, size, mark }));
    x += room + apart;
  });
  return { width: Math.max(1, x - apart), height, boxes, spans };
}

/** The times that are named under a picture of `layoutPiecePictureTimes`: where the marks stand close, not every one. */
export function readNamedPiecePictureTimes(spans: readonly PiecePictureSpan[]): readonly PiecePictureSpan[] {
  let free = -Infinity;
  return spans.filter(span => {
    const middle = span.x + span.width / 2;
    if (middle - TIME_NAME_PX / 2 < free) return false;
    free = middle + TIME_NAME_PX / 2 + GAP;
    return true;
  });
}

/** Narrow, several groups beside each other: one group's marks, five to a line. */
export function layoutPiecePictureBlock(group: Group, width: number): PiecePictureLayout {
  const { gap } = PIECE_NARROW;
  const size = Math.max(MARK_MIN, (width - gap * (BLOCK_COLUMNS - 1)) / BLOCK_COLUMNS);
  return layOutLines(group, width, size, gap, BLOCK_COLUMNS);
}

/** Narrow, one group by itself: big enough for a finger, and with many pieces small enough to be seen as one picture. */
export function layoutPiecePictureOpen(group: Group, width: number): PiecePictureLayout {
  const columns = Math.max(OPEN_COLUMNS, Math.ceil(Math.sqrt(group.marks.length / OPEN_HEIGHT)));
  const gap = OPEN_GAP * OPEN_COLUMNS / columns;
  const size = Math.min(OPEN_MARK_MAX, (width - gap * (columns - 1)) / columns);
  const ordered = sortPieceSteps(group.marks).flat();
  // Column by column from the ground up, as the wide picture stands.
  const high = Math.max(1, Math.ceil(ordered.length / columns));
  const boxes = ordered.map((mark, index) => ({
    key: mark.key, mark, size,
    x: Math.floor(index / high) * (size + gap), y: (high - 1 - index % high) * (size + gap),
  }));
  const height = high * (size + gap) - gap;
  return { width, height, boxes, spans: [{ key: group.key, x: 0, width, y: 0, height }] };
}

/** The mark an arrow key reaches: the nearest one in that direction, a straight line before a slanted one. */
export function movePiecePictureFocus(boxes: readonly PiecePictureBox[], from: PiecePictureBox, key: string): PiecePictureBox | null {
  if (key === 'Home') return boxes[0] ?? null;
  if (key === 'End') return boxes[boxes.length - 1] ?? null;
  const [dx, dy] = key === 'ArrowRight' ? [1, 0] : key === 'ArrowLeft' ? [-1, 0] : key === 'ArrowDown' ? [0, 1]
    : key === 'ArrowUp' ? [0, -1] : [0, 0];
  if (dx === 0 && dy === 0) return null;
  let best: PiecePictureBox | null = null;
  let distance = Infinity;
  for (const box of boxes) {
    const along = (box.x - from.x) * dx + (box.y - from.y) * dy;
    if (along <= 0.5) continue;
    const next = along + 3 * (Math.abs((box.x - from.x) * dy) + Math.abs((box.y - from.y) * dx));
    if (next < distance) { best = box; distance = next; }
  }
  return best;
}

/** The mark under a point; the gap around a mark belongs to it, so a finger or a slow mouse never falls between two. */
export function findPiecePictureBox(boxes: readonly PiecePictureBox[], x: number, y: number): PiecePictureBox | undefined {
  const reach = GAP / 2 + 0.5;
  return boxes.find(box => x >= box.x - reach && x < box.x + box.size + reach && y >= box.y - reach && y < box.y + box.size + reach);
}
