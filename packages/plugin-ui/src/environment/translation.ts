export type PluginTranslationValues = Readonly<Record<string, string | number>>;

export type PluginTranslate = (
  key: string,
  fallback?: string,
  values?: PluginTranslationValues,
) => string;
