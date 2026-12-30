export type VoiceRemoteCatalogState<Row> =
  | Readonly<{ phase: 'idle' | 'loading' }>
  | Readonly<{ phase: 'error' }>
  | Readonly<{ phase: 'ready'; rows: readonly Row[] }>;
