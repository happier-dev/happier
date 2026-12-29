import { lazyZodSchema } from '../../lazyZodSchema.js';
import { z } from '../../zodRuntimePolicy.js';

export const BrowserAutomationReadOnlyActionKindV1Schema = lazyZodSchema(() => z.enum([
  'getStatus',
  'snapshot',
  'semanticSnapshot',
  'queryElements',
  'getDiagnosticsSummary',
  'getActionTimeline',
  'waitFor',
  'check',
  'clipboardRead',
  'download',
  'getInteractionState',
]));
export type BrowserAutomationReadOnlyActionKindV1 = z.infer<
  typeof BrowserAutomationReadOnlyActionKindV1Schema
>;

export const BrowserAutomationMutatingActionKindV1Schema = lazyZodSchema(() => z.enum([
  'navigate',
  'reload',
  'goBack',
  'goForward',
  'click',
  'tap',
  'type',
  'press',
  'scroll',
  'hover',
  'focus',
  'select',
  'setValue',
  'upload',
  'clipboardWrite',
  'clipboardCut',
  'answerDialog',
  'drag',
  'evaluate',
  'startElementPicker',
  'cancelElementPicker',
]));
export type BrowserAutomationMutatingActionKindV1 = z.infer<
  typeof BrowserAutomationMutatingActionKindV1Schema
>;

export const BrowserAutomationActionKindV1Schema = lazyZodSchema(() => z.enum([
  ...BrowserAutomationReadOnlyActionKindV1Schema.options,
  ...BrowserAutomationMutatingActionKindV1Schema.options,
]));
export type BrowserAutomationActionKindV1 = z.infer<typeof BrowserAutomationActionKindV1Schema>;
