import * as zMini from '../../zodRuntimePolicy.js';
import { lazyZodSchema } from '../../lazyZodSchema.js';
import { measureSerializedStrictPluginJsonUtf8Bytes } from '../contributions/strictJsonValue.js';
import { PluginUiJsonValueV1Schema } from '../contributions/ui/json.js';

const PluginUiHostApiDiagnosticContributionRefV1Schema = lazyZodSchema(() => zMini.strictObject({
  pluginId: zMini.string().check(zMini.trim(), zMini.minLength(1)),
  localId: zMini.string().check(zMini.trim(), zMini.minLength(1)),
}));

export const PluginUiHostApiDiagnosticRemediationV1Schema = lazyZodSchema(() => zMini.discriminatedUnion('kind', [
  zMini.strictObject({ kind: zMini.literal('retry') }),
  zMini.strictObject({ kind: zMini.literal('openSettings'), path: zMini.string().check(zMini.trim(), zMini.minLength(1)) }),
  zMini.strictObject({ kind: zMini.literal('selectAccount'), service: PluginUiHostApiDiagnosticContributionRefV1Schema }),
  zMini.strictObject({ kind: zMini.literal('installDependency'), dependencyId: zMini.string().check(zMini.trim(), zMini.minLength(1)) }),
  zMini.strictObject({ kind: zMini.literal('openUrl'), url: zMini.string().check(zMini.trim(), zMini.minLength(1)) }),
]));
export type PluginUiHostApiDiagnosticRemediationV1 =
  zMini.infer<typeof PluginUiHostApiDiagnosticRemediationV1Schema>;

/** A plugin diagnostic must remain bounded before a mounted host logs it. */
export const PLUGIN_UI_HOST_API_DIAGNOSTIC_MAX_UTF8_BYTES_V1 = 8 * 1024;
export const PluginUiHostApiDiagnosticV1Schema = lazyZodSchema(() => zMini.strictObject({
  code: zMini.string().check(zMini.trim(), zMini.minLength(1)),
  severity: zMini.enum(['info', 'warning', 'error']),
  message: zMini.optional(zMini.string()),
  details: zMini.optional(PluginUiJsonValueV1Schema),
  remediation: zMini.optional(PluginUiHostApiDiagnosticRemediationV1Schema),
}).check(zMini.superRefine((value, context) => {
  if (
    measureSerializedStrictPluginJsonUtf8Bytes(
      value,
      'diagnostic',
      PLUGIN_UI_HOST_API_DIAGNOSTIC_MAX_UTF8_BYTES_V1,
    )
    > PLUGIN_UI_HOST_API_DIAGNOSTIC_MAX_UTF8_BYTES_V1
  ) {
    context.addIssue({
      code: 'custom',
      message: `Plugin UI diagnostic exceeds the ${PLUGIN_UI_HOST_API_DIAGNOSTIC_MAX_UTF8_BYTES_V1}-byte UTF-8 limit.`,
    });
  }
})));
export type PluginUiHostApiDiagnosticV1 =
  zMini.infer<typeof PluginUiHostApiDiagnosticV1Schema>;
