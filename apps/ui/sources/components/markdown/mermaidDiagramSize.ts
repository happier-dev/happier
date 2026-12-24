export type MermaidDiagramSize = Readonly<{ width: number; height: number }>;

export function readMermaidDiagramSize(viewBox: string | null): MermaidDiagramSize | null {
    const values = viewBox?.trim().split(/[\s,]+/).map(Number);
    if (values?.length !== 4 || !values.every(Number.isFinite)) return null;
    const [, , width, height] = values;
    return width > 0 && height > 0 ? { width, height } : null;
}
