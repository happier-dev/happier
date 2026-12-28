/** Per-row text slots keep identity combinations from creating a shape for every row. */
const ownTexts = new Set([
    'id', 'placeId', 'turnId', 'externalKey', 'inferenceId', 'responseKey', 'replyKeys', 'key', 'reportKey',
    'reportedTotalId', 'reportedTotalContributionIds', 'contributingEventIds', 'subjectKey',
    'sessionId', 'linkedSessionId', 'nativeSessionId', 'nativeSessionKey',
]);

type Shape = { kind: 'same'; value: unknown } | { kind: 'number' | 'date' | 'text' | 'bigint' }
    | { kind: 'list'; shapes: readonly Shape[] }
    | { kind: 'object'; template: Readonly<Record<PropertyKey, unknown>>; fields: ReadonlyArray<readonly [PropertyKey, Shape]> };

const number: Shape = { kind: 'number' };
const bigint: Shape = { kind: 'bigint' };
const date: Shape = { kind: 'date' };
const text: Shape = { kind: 'text' };
const shapeTokens = {
    number: Symbol(), date: Symbol(), text: Symbol(), bigint: Symbol(),
    object: Symbol(), list: Symbol(), end: Symbol(),
};
type ShapeKey = string | symbol | boolean | null | undefined;
type ShapeIndex = { next: Map<ShapeKey, ShapeIndex>; shape?: number };
const createShapeIndex = (): ShapeIndex => ({ next: new Map() });

const rowsPerBlock = 4096;

type Block = { shapes: ArrayLike<number>; numberStarts: ArrayLike<number>; textStarts: ArrayLike<number>; numbers: ArrayLike<number>; texts: string[] };

const createOpenBlock = () => ({ shapes: [] as number[], numberStarts: [] as number[], textStarts: [] as number[],
    numbers: [] as number[], texts: [] as string[] });

function ownKeys(value: object, keepSymbols: boolean): (string | symbol)[] {
    const keys: (string | symbol)[] = Object.keys(value);
    if (keepSymbols) {
        for (const key of Object.getOwnPropertySymbols(value)) {
            if (Object.prototype.propertyIsEnumerable.call(value, key)) keys.push(key);
        }
    }
    return keys;
}

function shapeOf(value: unknown, name: string | symbol, keepSymbols: boolean): Shape {
    if (typeof value === 'number') return number;
    if (typeof value === 'bigint') return bigint;
    if (typeof value === 'string') return typeof name === 'string' && ownTexts.has(name) ? text : { kind: 'same', value };
    if (value === null || typeof value !== 'object') return { kind: 'same', value };
    if (value instanceof Date) return date;
    const keys = ownKeys(value, keepSymbols);
    const shapes = keys.map(key => shapeOf(Reflect.get(value, key), Array.isArray(value) ? name : key, keepSymbols));
    if (shapes.every(shape => shape.kind === 'same')) return { kind: 'same', value };
    if (Array.isArray(value)) return { kind: 'list', shapes };
    const fields = keys.map((key, index) => [key, shapes[index]!] as const);
    // Install the whole shape once. Adding wide rows' fields individually
    // makes V8 store a property dictionary for every replayed row.
    const template = Object.fromEntries(fields.map(([key, shape]) => [key, shape.kind === 'same' ? shape.value : undefined]));
    return { kind: 'object', template, fields: fields.filter(([, shape]) => shape.kind !== 'same') };
}

/**
 * Plain rows as numbers and their own texts beside the parts they share: about a tenth of the memory of the rows.
 * Reading a row gives an equal one. Parts without a number or an own text are the same object in every row.
 */
export class PackedRows<Row extends object> {
    private readonly blocks: Block[] = [];
    private readonly shapes: Shape[] = [];
    private shapeIndex = createShapeIndex();
    private open = createOpenBlock();
    length = 0;

    constructor(private readonly keepSymbols = false) {}

    clear(): void {
        this.blocks.length = 0;
        this.shapes.length = 0;
        this.shapeIndex = createShapeIndex();
        this.open = createOpenBlock();
        this.length = 0;
    }

    add(row: Row): number {
        const { open } = this;
        open.numberStarts.push(open.numbers.length);
        const textStart = open.texts.length;
        open.textStarts.push(textStart);
        let position = this.shapeIndex;
        const advance = (key: ShapeKey) => {
            let next = position.next.get(key);
            if (!next) position.next.set(key, next = createShapeIndex());
            position = next;
        };
        // Walk the existing shape index while writing the row slots. Shape
        // tokens delimit values so strings and symbol keys need no encoding.
        const write = (value: unknown, name: string | symbol): void => {
            if (value === null) return advance(null);
            switch (typeof value) {
                case 'number': open.numbers.push(value); return advance(shapeTokens.number);
                case 'bigint': open.texts.push(String(value)); return advance(shapeTokens.bigint);
                case 'string': {
                    if (typeof name !== 'string' || !ownTexts.has(name)) return advance(value);
                    // The same text can stand in a row twice.
                    const known = open.texts.indexOf(value, textStart);
                    open.texts.push(known < 0 ? value : open.texts[known]!);
                    return advance(shapeTokens.text);
                }
                case 'boolean': return advance(value);
                case 'undefined': return advance(undefined);
                case 'object': break;
                default: throw new Error('A packed row holds plain values only');
            }
            if (value instanceof Date) { open.numbers.push(value.getTime()); return advance(shapeTokens.date); }
            const list = Array.isArray(value);
            advance(list ? shapeTokens.list : shapeTokens.object);
            for (const key of ownKeys(value, this.keepSymbols)) {
                advance(key);
                write(Reflect.get(value, key), list ? name : key);
            }
            advance(shapeTokens.end);
        };
        write(row, '');
        const shape = position.shape ??= this.shapes.push(shapeOf(row, '', this.keepSymbols)) - 1;
        open.shapes.push(shape);
        if (open.shapes.length === rowsPerBlock) {
            this.blocks.push({ shapes: Uint32Array.from(open.shapes), numberStarts: Uint32Array.from(open.numberStarts),
                textStarts: Uint32Array.from(open.textStarts), numbers: Float64Array.from(open.numbers), texts: open.texts.slice() });
            this.open = createOpenBlock();
        }
        return this.length++;
    }

    *[Symbol.iterator](): IterableIterator<Row> {
        for (let index = 0; index < this.length; index += 1) yield this.read(index);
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
                case 'bigint': return BigInt(block.texts[nextText++]!);
                case 'text': return block.texts[nextText++]!;
                case 'list': return shape.shapes.map(build);
                case 'object': {
                    const parts = { ...shape.template };
                    for (const [key, field] of shape.fields) parts[key] = build(field);
                    return parts;
                }
            }
        };
        return build(this.shapes[block.shapes[at]!]!) as Row;
    }
}
