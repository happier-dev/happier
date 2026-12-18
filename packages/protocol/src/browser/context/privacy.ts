import type { BrowserContextLifecycleStateV1 } from './v1.js';
import sensitiveFieldsProbe from './sensitiveFieldsExpression.json' with { type: 'json' };

/**
 * Presence-only probe for the native WebView, generated from the same field rule as the CDP census.
 * The JSON stays an object: Jiti (source-mode plugin graphs) cannot import a top-level primitive.
 */
export const browserContextSensitiveFieldsExpression: string = sensitiveFieldsProbe.expression;
/** The same generated checker, for consumers with an already-selected element. */
export const browserContextSensitiveElementPredicate: string = sensitiveFieldsProbe.elementPredicate;

export type BrowserContextPrivacyState = Extract<
  BrowserContextLifecycleStateV1,
  'sensitiveOrigin' | 'sensitiveFieldsPresent' | 'ephemeralOnly'
>;

export type BrowserContextPrivacyDenial = Readonly<{
  lifecycleState: BrowserContextPrivacyState;
  reasonCode:
    | 'browser_context_sensitive_origin'
    | 'browser_context_sensitive_fields_present'
    | 'browser_context_ephemeral_only';
}>;

/** The shared export floor. Sources establish privacy facts; consumers never override them. */
export function resolveBrowserContextPrivacyDenial(
  privacyState: BrowserContextPrivacyState | null | undefined,
): BrowserContextPrivacyDenial | null {
  switch (privacyState) {
    case 'sensitiveOrigin':
      return { lifecycleState: privacyState, reasonCode: 'browser_context_sensitive_origin' };
    case 'sensitiveFieldsPresent':
      return { lifecycleState: privacyState, reasonCode: 'browser_context_sensitive_fields_present' };
    case 'ephemeralOnly':
      return { lifecycleState: privacyState, reasonCode: 'browser_context_ephemeral_only' };
    case null:
    case undefined:
      return null;
  }
}
