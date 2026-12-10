import { isRecord } from '@happier-dev/plugin-sdk';
import { createProviderErrorV1, ProviderBatchJobSchema, ProviderBatchResultSchema, ProviderBatchResultsSchema,
  type ProviderBatchHandler } from '@happier-dev/plugin-sdk/providers';

const batchPath = '/api/v1/batches';
const invalidResponse = { status: 'error', error: createProviderErrorV1('provider_probe_response_invalid') } as const;

export const runOpenRouterBatch: ProviderBatchHandler = async (operation, { request, signal }) => {
  const response = await request(encodeBatchRequest(operation));
  const value: unknown = await response.json().catch(() => undefined);
  signal.throwIfAborted();
  if (!response.ok) {
    const error = isRecord(value) && isRecord(value.error) ? value.error : undefined;
    const failure = ProviderBatchResultSchema.safeParse({ status: 'vendor_refused', httpStatus: response.status,
      ...(typeof error?.message === 'string' && error.message !== '' ? { error: {
        message: error.message, ...((typeof error.code === 'string' || typeof error.code === 'number') ? { code: error.code } : {}),
      } } : {}) });
    const refusal = failure.success && failure.data.status === 'vendor_refused'
      ? failure.data
      : { status: 'vendor_refused' as const, httpStatus: response.status };
    return operation.operation === 'cancel' && (response.status === 403 || response.status === 409)
      ? { ...refusal, cancellationStatusUnconfirmed: true }
      : refusal;
  }
  if (!isRecord(value)) return invalidResponse;
  if (operation.operation === 'results') return readResults(value);
  if (operation.operation !== 'submit' && value.id !== operation.batchId) return invalidResponse;
  const counts = isRecord(value.request_counts) ? value.request_counts : undefined;
  const error = isRecord(value.error) ? value.error : undefined;
  // OpenRouter does not identify which Google Vertex jobs support cancellation.
  const cancelAvailable = value.status === 'in_progress' && value.provider === 'OpenAI';
  const batch = ProviderBatchJobSchema.safeParse({ id: value.id, state: value.status, model: value.model,
    endpoint: value.endpoint, ...(typeof value.provider === 'string' && value.provider !== '' ? { provider: value.provider } : {}),
    ...(cancelAvailable ? { cancelAvailable: true } : {}),
    requestCounts: { total: counts?.total, completed: counts?.completed, failed: counts?.failed },
    ...(typeof error?.message === 'string' && error.message !== '' ? { error: { message: error.message } } : {}),
  });
  return batch.success ? { status: 'success', batch: batch.data } : invalidResponse;
};

function encodeBatchRequest(operation: Parameters<ProviderBatchHandler>[0]): Parameters<Parameters<ProviderBatchHandler>[1]['request']>[0] {
  if (operation.operation === 'submit') {
    const { endpoint, model, requests } = operation;
    // OpenRouter streams the submit body and expects endpoint and model before requests.
    return { method: 'POST', path: batchPath, body: { endpoint, model,
      requests: requests.map(({ customId, body }) => ({ custom_id: customId, body })),
    } };
  }
  const path = `${batchPath}/${encodeURIComponent(operation.batchId)}`;
  if (operation.operation === 'cancel') return { method: 'POST', path: `${path}/cancel` };
  if (operation.operation === 'status') return { method: 'GET', path };
  const search = operation.cursor ? `?${new URLSearchParams({ cursor: operation.cursor })}` : '';
  return { method: 'GET', path: `${path}/results${search}` };
}

function readResults(value: Record<string, unknown>): Awaited<ReturnType<ProviderBatchHandler>> {
  if (!Array.isArray(value.data) || typeof value.has_more !== 'boolean'
    || (value.has_more ? typeof value.next_cursor !== 'string' : value.next_cursor !== null)) return invalidResponse;
  const results = ProviderBatchResultsSchema.safeParse({ nextCursor: value.next_cursor,
    rows: value.data.map((row: unknown) => isRecord(row) ? { customId: row.custom_id,
      response: row.response, error: row.error } : row),
  });
  return results.success ? { status: 'success', results: results.data } : invalidResponse;
}
