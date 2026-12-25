/** Texts that differ from row to row. Everything else that rows have in common is held once. */
const ownTexts = new Set(['id', 'placeId', 'turnId', 'externalKey', 'inferenceId', 'responseKey', 'replyKeys', 'key', 'reportKey']);

type Shape = { kind: 'same'; value: unknown } | { kind: 'number' | 'date' | 'text' }
    | { kind: 'parts'; keys: readonly string[]; shapes: readonly Shape[]; list: boolean };

const number: Shape = { kind: 'number' };
const date: Shape = { kind: 'date' };
const text: Shape = { kind: 'text' };
const rowsPerBlock = 4096;

type Block = { shapes: ArrayLike<number>; numberStarts: ArrayLike<number>; textStarts: ArrayLike<number>; numbers: ArrayLike<number>; texts: string[] };

const createOpenBlock = () => ({ shapes: [] as number[], numberStarts: [] as number[], textStarts: [] as number[],
    numbers: [] as number[], texts: [] as string[] });

function shapeOf(value: unknown, name: string): Shape {
    if (typeof value === 'number') return number;
    if (typeof value === 'string') return ownTexts.has(name) ? text : { kind: 'same', value };
    if (value === null || typeof value !== 'object') return { kind: 'same', value };
    if (value instanceof Date) return date;
    const keys = Object.keys(value);
    const shapes = keys.map(key => shapeOf(Reflect.get(value, key), Array.isArray(value) ? name : key));
    return shapes.every(shape => shape.kind === 'same') ? { kind: 'same', value } : { kind: 'parts', keys, shapes, list: Array.isArray(value) };
}

/**
 * Plain rows as numbers and their own texts beside the parts they share: about a tenth of the memory of the rows.
 * Reading a row gives an equal one. Parts without a number or an own text are the same object in every row.
 */
export class PackedRows<Row extends object> {
    private readonly blocks: Block[] = [];
    private readonly shapes: Shape[] = [];
    private readonly shapeIndex = new Map<string, number>();
    private open = createOpenBlock();
    length = 0;

    add(row: Row): number {
        const { open } = this;
        open.numberStarts.push(open.numbers.length);
        const textStart = open.texts.length;
        open.textStarts.push(textStart);
        const write = (value: unknown, name: string): string => {
            if (value === null) return '~';
            switch (typeof value) {
                case 'number': open.numbers.push(value); return '#';
                case 'string': {
                    if (!ownTexts.has(name)) return `${value.length}:${value}`;
                    // The same text can stand in a row twice.
                    const known = open.texts.indexOf(value, textStart);
                    open.texts.push(known < 0 ? value : open.texts[known]!);
                    return '$';
                }
                case 'boolean': return value ? '+' : '-';
                case 'undefined': return '?';
                case 'object': break;
                default: throw new Error('A packed row holds plain values only');
            }
            if (value instanceof Date) { open.numbers.push(value.getTime()); return '@'; }
            const list = Array.isArray(value);
            let shape = list ? '[' : '{';
            for (const key in value) shape += `${key}=${write((value as Record<string, unknown>)[key], list ? name : key)},`;
            return shape + '}';
        };
        const key = write(row, '');
        let shape = this.shapeIndex.get(key);
        if (shape === undefined) {
            shape = this.shapes.push(shapeOf(row, '')) - 1;
            this.shapeIndex.set(key, shape);
        }
        open.shapes.push(shape);
        if (open.shapes.length === rowsPerBlock) {
            this.blocks.push({ shapes: Uint32Array.from(open.shapes), numberStarts: Uint32Array.from(open.numberStarts),
                textStarts: Uint32Array.from(open.textStarts), numbers: Float64Array.from(open.numbers), texts: open.texts.slice() });
            this.open = createOpenBlock();
        }
        return this.length++;
    }

    read(index: number): Row {
        const block: Block = this.blocks[Math.floor(index / rowsPerBlock)] ?? this.open;
        const at = index % rowsPerBlock;
        let nextNumber = block.numberStarts[at]!;
        let nextText = block.textStarts[at]!;
        const build = (shape: Shape): unknown => {
            switch (shape.kind) {
                case 'same': return shape.value;
                case 'number': return block.numbers[nextNumber++]!;
                case 'date': return new Date(block.numbers[nextNumber++]!);
                case 'text': return block.texts[nextText++]!;
                case 'parts': {
                    const { keys, shapes } = shape;
                    if (shape.list) return shapes.map(build);
                    const parts: Record<string, unknown> = {};
                    for (let part = 0; part < keys.length; part++) parts[keys[part]!] = build(shapes[part]!);
                    return parts;
                }
            }
        };
        return build(this.shapes[block.shapes[at]!]!) as Row;
    }
}
