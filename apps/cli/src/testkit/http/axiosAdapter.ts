import axios, { AxiosError, type AxiosAdapter, type AxiosRequestConfig, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios'
import { Readable } from 'node:stream'
import type { FastifyInstance } from 'fastify'
import type { InjectOptions, Response as LightMyRequestResponse } from 'light-my-request'
import { vi } from 'vitest'
import { decodeExternalActionHttpBodyV1, EXTERNAL_ACTION_HTTP_BODY_HEADER_V1,
  EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1 } from '@happier-dev/protocol/actions/externalActionHttpTransportV1'

/** Existing method-boundary fixtures must also receive generic Axios requests.
 * Keep their one HTTP handler/schema per route; never let a new request entry
 * point escape to a real Home while get/post are fixture-owned. */
export function installAxiosRequestMethodAdapter(): () => void {
  const request = vi.spyOn(axios, 'request').mockImplementation(config => {
    if (!config.url) throw new Error('axios fixture: missing url')
    const method = (config.method ?? 'get').toLowerCase()
    if (method === 'get') return axios.get(config.url, config)
    if (method === 'post') return axios.post(config.url, config.data, config)
    throw new Error(`axios fixture: unexpected method: ${method}`)
  })
  return () => { request.mockRestore() }
}

function normalizeHeaders(headers: AxiosRequestConfig['headers']): Record<string, string> {
  if (!headers) return {}

  if (typeof (headers as { toJSON?: unknown }).toJSON === 'function') {
    const jsonHeaders = (headers as { toJSON: () => Record<string, unknown> }).toJSON()
    return Object.fromEntries(
      Object.entries(jsonHeaders)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [key, String(value)]),
    )
  }

  if (typeof headers === 'object') {
    return Object.fromEntries(
      Object.entries(headers)
        .filter(([, value]) => value !== undefined && value !== null)
        .map(([key, value]) => [key, String(value)]),
    )
  }

  return {}
}

function normalizePayload(data: unknown): string | undefined {
  if (data === undefined || data === null) return undefined
  if (typeof data === 'string') return data
  return JSON.stringify(data)
}

function parseResponsePayload(payloadText: string, contentType: string | undefined): unknown {
  const trimmed = payloadText.trim()
  const shouldParseJson =
    (typeof contentType === 'string' && contentType.toLowerCase().includes('application/json')) ||
    trimmed.startsWith('{') ||
    trimmed.startsWith('[')

  if (!shouldParseJson) return payloadText
  try {
    return JSON.parse(payloadText)
  } catch {
    return payloadText
  }
}

function toInjectMethod(method: string | undefined): NonNullable<InjectOptions['method']> {
  const normalized = (method ?? 'get').toLowerCase()
  switch (normalized) {
    case 'delete':
    case 'get':
    case 'head':
    case 'patch':
    case 'post':
    case 'put':
    case 'options':
      return normalized
    default:
      throw new Error(`axios adapter: unsupported method: ${method ?? ''}`)
  }
}

/** A signed request travels as a POST that carries its proofs in the body. Home restores the original
 * request before routing; `restoreSignedRequests` gives a fixture's routes that same view. */
function restoreSignedRequest(options: InjectOptions & { headers: Record<string, string> }): InjectOptions {
  const headers = new Map(Object.entries(options.headers).map(([key, value]) => [key.toLowerCase(), value]))
  const marker = headers.get(EXTERNAL_ACTION_HTTP_BODY_HEADER_V1)
  if (!marker || typeof options.payload !== 'string') return options
  const frame = decodeExternalActionHttpBodyV1(JSON.parse(options.payload))
  if (!frame) return options
  headers.delete(EXTERNAL_ACTION_HTTP_BODY_HEADER_V1)
  headers.delete('content-length')
  if (frame.body === undefined) headers.delete('content-type')
  return {
    ...options,
    ...(marker === EXTERNAL_ACTION_HTTP_READ_BODY_MARKER_V1 ? { method: 'get' as const } : {}),
    headers: { ...Object.fromEntries(headers), ...frame.headers },
    payload: normalizePayload(frame.body),
  }
}

export function installAxiosFastifyAdapter(params: Readonly<{ app: FastifyInstance; origin: string; restoreSignedRequests?: boolean }>): () => void {
  const defaults = axios.defaults as typeof axios.defaults & { adapter?: AxiosAdapter | AxiosAdapter[] }
  const originalAdapter = defaults.adapter

  const adapter: AxiosAdapter = async (config: InternalAxiosRequestConfig): Promise<AxiosResponse> => {
    if (!config.url) throw new Error('axios adapter: missing url')

    const requestUrl = new URL(axios.getUri(config), params.origin)
    if (requestUrl.origin !== params.origin) {
      throw new Error(`axios adapter: unexpected origin: ${requestUrl.origin}`)
    }

    const method = toInjectMethod(config.method)
    const sentRequest = {
      method,
      url: `${requestUrl.pathname}${requestUrl.search}`,
      headers: normalizeHeaders(config.headers),
      payload: normalizePayload(config.data),
    }
    const injectOptions = params.restoreSignedRequests ? restoreSignedRequest(sentRequest) : sentRequest
    const injectResponse = await new Promise<LightMyRequestResponse>((resolve, reject) => {
      params.app.inject(injectOptions, (err, response) => {
        if (err) {
          reject(err)
          return
        }
        if (!response) {
          reject(new Error('axios adapter: fastify inject did not return a response'))
          return
        }
        resolve(response)
      })
    })

    const responseHeaders = Object.fromEntries(
      Object.entries(injectResponse.headers).map(([key, value]) => [key, Array.isArray(value) ? value.join(', ') : String(value ?? '')]),
    )
    const contentTypeHeader = responseHeaders['content-type'] ?? responseHeaders['Content-Type']
    const contentType = typeof contentTypeHeader === 'string' ? contentTypeHeader : undefined
    const payloadText =
      typeof injectResponse.payload === 'string' ? injectResponse.payload : String(injectResponse.payload ?? '')

    const response: AxiosResponse = {
      data: config.responseType === 'stream' ? Readable.from([Buffer.from(payloadText, 'utf8')]) : parseResponsePayload(payloadText, contentType),
      status: injectResponse.statusCode,
      statusText: injectResponse.statusMessage ?? '',
      headers: responseHeaders,
      config,
      request: {},
    }

    const validateStatus = config.validateStatus
    if (validateStatus && !validateStatus(injectResponse.statusCode)) {
      const errorCode = injectResponse.statusCode >= 500 ? AxiosError.ERR_BAD_RESPONSE : AxiosError.ERR_BAD_REQUEST
      throw new AxiosError(
        `Request failed with status code ${injectResponse.statusCode}`,
        errorCode,
        config,
        {},
        response,
      )
    }

    return response
  }

  defaults.adapter = adapter
  return () => {
    defaults.adapter = originalAdapter
  }
}
