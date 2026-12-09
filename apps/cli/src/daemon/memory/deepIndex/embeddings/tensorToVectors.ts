export type FeatureExtractionTensorLike = {
  tolist?: () => unknown;
  data?: unknown;
  dims?: unknown;
};

function toFloat32ArrayRow(value: unknown): Float32Array | null {
  if (!Array.isArray(value) || value.length === 0) return null;
  const out = new Float32Array(value.length);
  for (let index = 0; index < value.length; index += 1) {
    const next = Number(value[index]);
    out[index] = Number.isFinite(next) ? next : 0;
  }
  return out;
}

function splitBatchFromFlat(data: Float32Array, batch: number, dims: number): Float32Array[] {
  const out: Float32Array[] = new Array(batch);
  for (let index = 0; index < batch; index += 1) {
    const start = index * dims;
    const row = data.slice(start, start + dims);
    for (let col = 0; col < dims; col += 1) {
      if (!Number.isFinite(row[col]!)) row[col] = 0;
    }
    out[index] = row;
  }
  return out;
}

export async function tensorToVectors(
  tensor: FeatureExtractionTensorLike,
  expectedBatch: number,
): Promise<Float32Array[]> {
  const dimsRaw = tensor?.dims;
  const data = tensor?.data instanceof Float32Array ? tensor.data : null;
  if (data && Array.isArray(dimsRaw) && dimsRaw.length >= 2) {
    const batch = Number.isFinite(Number(dimsRaw[0])) ? Math.trunc(Number(dimsRaw[0])) : 0;
    const width = Number.isFinite(Number(dimsRaw[1])) ? Math.trunc(Number(dimsRaw[1])) : 0;
    if (batch > 0 && width > 0 && batch === expectedBatch && data.length === batch * width) {
      return splitBatchFromFlat(data, batch, width);
    }
  }

  const tolist = typeof tensor?.tolist === 'function' ? () => tensor.tolist?.() : null;
  if (tolist) {
    const list = await tolist();
    if (Array.isArray(list) && Array.isArray(list[0])) {
      const rows: Float32Array[] = [];
      for (const rowValue of list) {
        const row = toFloat32ArrayRow(rowValue);
        if (row) rows.push(row);
      }
      return expectedBatch === 1 ? rows.slice(0, 1) : rows;
    }
  }

  return [];
}
