import { providerCatalogFields } from './fields.js';
import { ProviderCatalogParserV1Schema, readBundledProviderCatalogParserFactV1 } from './descriptorV1.js';
import type { BundledProviderCatalogParserV1, ProviderCatalogParserV1 } from './descriptorV1.js';
import { ProviderCatalogProbeModelV1Schema } from './merge.js';
import type { ProviderCatalogProbeModelV1 } from './merge.js';
import { ProviderModelLoadStateV1Schema } from '../runtimeState/v1.js';
import type { ProviderModelLoadStateV1 } from '../runtimeState/v1.js';
import { parseAnthropicModelCatalog } from './anthropic.js';
import { readProviderCatalogReasoningModelOptions } from './reasoningEffort.js';

export { providerCatalogFields } from './fields.js';

type ProviderCatalogPage = Readonly<{
  requestParameter: string;
  itemsOnPage: number;
  totalItems: number;
} & ({ page: number } | { mode: 'offset' })>;

export type ParsedProviderCatalogResponse = Readonly<{
  models: readonly ProviderCatalogProbeModelV1[];
  loadStates: readonly Readonly<{
    modelId: string;
    loadState: ProviderModelLoadStateV1;
    loadedInstance?: true;
  }>[];
  pagination?: ProviderCatalogPage;
}>;

function normalizeModels(models: readonly ProviderCatalogProbeModelV1[]): readonly ProviderCatalogProbeModelV1[] {
  const parsed = models.map((model) => ProviderCatalogProbeModelV1Schema.parse(model));
  const seen = new Set<string>();
  for (const model of parsed) {
    if (seen.has(model.id)) throw new TypeError('Duplicate provider model id');
    seen.add(model.id);
  }
  return parsed;
}

function parseOpenAiModels(input: unknown): ParsedProviderCatalogResponse {
  const rows = providerCatalogFields.array(providerCatalogFields.requiredData(input, 'data'), 'OpenAI model list');
  return {
    models: normalizeModels(rows.map((row) => {
      const id = providerCatalogFields.requiredString(row, 'id');
      const name = providerCatalogFields.optionalString(row, 'name');
      const contextWindowTokens = providerCatalogFields.contextWindowTokens(row, 'context_length');
      const purposeProperty = Object.getOwnPropertyDescriptor(row, 'happier_connected_account_purposes');
      if (purposeProperty && (!purposeProperty.enumerable || !('value' in purposeProperty))) {
        throw new TypeError('Provider model purposes must be data');
      }
      const connectedAccountPurposes = purposeProperty
        ? ProviderCatalogProbeModelV1Schema.shape.connectedAccountPurposes.parse(purposeProperty.value)
        : undefined;
      const architecture = providerCatalogFields.optionalData(row, 'architecture');
      const imageInput = providerCatalogFields.listCapability(providerCatalogFields.optionalData(architecture, 'input_modalities'), 'image');
      const toolRoundTrips = providerCatalogFields.listCapability(providerCatalogFields.optionalData(row, 'supported_parameters'), 'tools');
      const modelOptions = readProviderCatalogReasoningModelOptions(providerCatalogFields.optionalData(row, 'reasoning'));
      const reasoningControls = modelOptions.length > 0 ? 'supported' as const : undefined;
      const capabilities = {
        ...(imageInput === undefined ? {} : { imageInput }),
        ...(toolRoundTrips === undefined ? {} : { toolRoundTrips }),
        ...(reasoningControls === undefined ? {} : { reasoningControls }),
      };
      return { id, ...(name === undefined ? {} : { name }),
        ...(contextWindowTokens === undefined ? {} : { contextWindowTokens }),
        ...(Object.keys(capabilities).length > 0 ? { capabilities } : {}),
        ...(modelOptions.length > 0 ? { modelOptions: [...modelOptions] } : {}),
        ...(connectedAccountPurposes === undefined ? {} : { connectedAccountPurposes }) };
    })),
    loadStates: [],
  };
}

/**
 * A catalog wire format implementation: maps one decoded response body onto
 * model rows. Bundled formats and plugin-contributed formats implement the
 * exact same contract.
 */
export type ProviderCatalogFormatParser = (input: unknown) => Readonly<{
  models: readonly ProviderCatalogProbeModelV1[];
  loadStates?: readonly Readonly<{
    modelId: string;
    loadState: ProviderModelLoadStateV1;
    loadedInstance?: true;
  }>[];
  /** Numeric paging on the same admitted catalog URL. Offset mode counts raw rows. */
  pagination?: ProviderCatalogPage;
}>;

/**
 * The formats Happier bundles an implementation for. A Provider plugin
 * contributes any other format through the `providers` contribution family; the
 * bundled set never decides whether a declared format is valid.
 */
export const BUNDLED_PROVIDER_CATALOG_FORMAT_PARSERS: Readonly<
  Record<BundledProviderCatalogParserV1, ProviderCatalogFormatParser>
> = Object.freeze({
  'openai-models': parseOpenAiModels,
  'anthropic-models': parseAnthropicModelCatalog,
});

/**
 * Raised when a declared catalog format has no reachable implementation: no
 * bundled parser and no contributed parser from a currently active Provider
 * plugin. The response is never handed to another format's parser.
 */
export class ProviderCatalogFormatUnavailableError extends Error {
  readonly parser: ProviderCatalogParserV1;
  constructor(parser: ProviderCatalogParserV1) {
    super(`Provider catalog format '${parser}' has no available implementation`);
    this.name = 'ProviderCatalogFormatUnavailableError';
    this.parser = parser;
  }
}

/** A Provider implementation owns its declared format; shared wire codecs serve custom templates. */
export function resolveProviderCatalogFormatParser(
  parser: ProviderCatalogParserV1,
  contributedParsers?: Readonly<Record<string, ProviderCatalogFormatParser>>,
): ProviderCatalogFormatParser | null {
  const contributed = contributedParsers
    ? Object.getOwnPropertyDescriptor(contributedParsers, parser)
    : undefined;
  return contributed && contributed.enumerable && typeof contributed.value === 'function'
    ? contributed.value as ProviderCatalogFormatParser
    : readBundledProviderCatalogParserFactV1(BUNDLED_PROVIDER_CATALOG_FORMAT_PARSERS, parser);
}

/**
 * Host-owned normalization of any format's output. A contributed format decides
 * the model rows; the catalog's schema and dedupe stay here.
 */
function normalizeLoadStates(
  loadStates: unknown,
  models: readonly ProviderCatalogProbeModelV1[],
): ParsedProviderCatalogResponse['loadStates'] {
  if (loadStates === undefined) return Object.freeze([]);
  const rows = providerCatalogFields.array(loadStates, 'Provider model load state list');
  const modelIds = new Set(models.map((model) => model.id));
  const seen = new Set<string>();
  const normalized = rows.map((row) => {
    const modelId = providerCatalogFields.requiredString(row, 'modelId');
    if (!modelIds.has(modelId)) {
      throw new TypeError('Provider model load state names a model absent from the catalog');
    }
    if (seen.has(modelId)) throw new TypeError('Duplicate provider model load state');
    seen.add(modelId);
    const loadState = ProviderModelLoadStateV1Schema.parse(
      providerCatalogFields.requiredData(row, 'loadState'),
    );
    const loadedInstance = providerCatalogFields.optionalData(row, 'loadedInstance');
    if (loadedInstance !== undefined && (loadedInstance !== true || loadState !== 'loaded')) {
      throw new TypeError('An exact Provider instance must be loaded');
    }
    return { modelId, loadState, ...(loadedInstance === true ? { loadedInstance: true as const } : {}) };
  });
  return Object.freeze(normalized);
}

function normalizeParsedCatalog(
  result: ReturnType<ProviderCatalogFormatParser>,
): ParsedProviderCatalogResponse {
  const models = providerCatalogFields.array(result.models, 'Provider model list');
  const normalizedModels = normalizeModels(models as readonly ProviderCatalogProbeModelV1[]);
  const pagination = result.pagination;
  if (pagination && (!/^[a-zA-Z0-9_-]+$/u.test(pagination.requestParameter)
    || ('page' in pagination
      ? !Number.isSafeInteger(pagination.page) || pagination.page < 1
      : pagination.mode !== 'offset')
    || !Number.isSafeInteger(pagination.itemsOnPage) || pagination.itemsOnPage < normalizedModels.length
    || !Number.isSafeInteger(pagination.totalItems) || pagination.totalItems < pagination.itemsOnPage)) {
    throw new TypeError('Invalid provider catalog pagination');
  }
  return {
    models: normalizedModels,
    // Load states are contributed data exactly like the model rows: bound and
    // validate them here so an invalid contributed row is reported as an
    // invalid probe response instead of surfacing later as a storage failure.
    loadStates: normalizeLoadStates(result.loadStates, normalizedModels),
    ...(pagination ? { pagination } : {}),
  };
}

export function parseProviderCatalogResponse(
  parser: ProviderCatalogParserV1,
  input: unknown,
  contributedParsers?: Readonly<Record<string, ProviderCatalogFormatParser>>,
): ParsedProviderCatalogResponse {
  const parserId = ProviderCatalogParserV1Schema.parse(parser);
  const parse = resolveProviderCatalogFormatParser(parserId, contributedParsers);
  if (!parse) throw new ProviderCatalogFormatUnavailableError(parserId);
  return normalizeParsedCatalog(parse(input));
}

type ProjectedCatalogPage = Readonly<{
  value: ParsedProviderCatalogResponse;
  finalUrl: string;
  compatibilityDiagnostic: boolean;
}>;

/** Complete the parser's exact page contract using the caller's admitted transport. */
export async function collectProviderCatalogPages(input: Readonly<{
  requestUrl: string;
  first: ProjectedCatalogPage;
  readPage(path: string): Promise<ProjectedCatalogPage>;
  invalidResponse(): Error;
}>): Promise<Readonly<{ finalUrl: string; compatibilityDiagnostic: boolean; catalog: ParsedProviderCatalogResponse }>> {
  const result = input.first;
  const { pagination } = result.value;
  if (pagination) {
    const url = new URL(input.requestUrl);
    const { requestParameter, totalItems } = pagination;
    const firstPosition = 'page' in pagination ? pagination.page : 0;
    const defaultPosition = 'page' in pagination ? '1' : '0';
    if (result.finalUrl !== url.href || (url.searchParams.get(requestParameter) ?? defaultPosition) !== String(firstPosition)) {
      throw input.invalidResponse();
    }
    const models = new Map(result.value.models.map(model => [model.id, model]));
    const loadStates = [...result.value.loadStates];
    let compatibilityDiagnostic = result.compatibilityDiagnostic;
    let pageInfo = pagination;
    let position = firstPosition;
    let itemsRead = pagination.itemsOnPage;
    while (itemsRead < totalItems) {
      if (pageInfo.itemsOnPage === 0) throw input.invalidResponse();
      position += 'page' in pageInfo ? 1 : pageInfo.itemsOnPage;
      url.searchParams.set(requestParameter, String(position));
      const { value, compatibilityDiagnostic: pageDiagnostic } = await input.readPage(`${url.pathname}${url.search}`);
      if (value.pagination?.requestParameter !== requestParameter || value.pagination.totalItems !== totalItems
        || ('page' in pageInfo
          ? !('page' in value.pagination) || value.pagination.page !== position
          : 'page' in value.pagination)) {
        throw input.invalidResponse();
      }
      pageInfo = value.pagination;
      itemsRead += pageInfo.itemsOnPage;
      compatibilityDiagnostic ||= pageDiagnostic;
      for (const model of value.models) {
        if (models.has(model.id)) throw input.invalidResponse();
        models.set(model.id, model);
      }
      loadStates.push(...value.loadStates);
    }
    if (itemsRead !== totalItems) throw input.invalidResponse();
    return { finalUrl: result.finalUrl, compatibilityDiagnostic,
      catalog: { models: [...models.values()], loadStates } };
  }
  return { finalUrl: result.finalUrl, compatibilityDiagnostic: result.compatibilityDiagnostic, catalog: result.value };
}

/** Primary rows win, including the load state for each model they own. */
export function mergeSupplementalProviderCatalog(primary: ParsedProviderCatalogResponse,
  supplement: ParsedProviderCatalogResponse): ParsedProviderCatalogResponse {
  const known = new Set(primary.models.map(model => model.id));
  return {
    models: [...primary.models, ...supplement.models.filter(model => !known.has(model.id))],
    loadStates: [...primary.loadStates, ...supplement.loadStates.filter(state => !known.has(state.modelId))],
  };
}
