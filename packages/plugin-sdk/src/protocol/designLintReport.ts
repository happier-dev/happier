import {
    defineProtocolArray, defineProtocolLiteral, defineProtocolNumber, defineProtocolObject,
    defineProtocolString, defineProtocolUnion,
} from './protocolFacade.js';

const closed = { policy: 'closed' } as const;
const checkState = defineProtocolUnion([
    defineProtocolLiteral('passed'), defineProtocolLiteral('issues'), defineProtocolLiteral('not_checked'),
]);
const issue = defineProtocolObject({
    code: defineProtocolUnion([
        defineProtocolLiteral('font_size_too_small'), defineProtocolLiteral('low_contrast'),
        defineProtocolLiteral('contrast_not_checked'), defineProtocolLiteral('safe_zone_overflow'),
        defineProtocolLiteral('outside_frame'), defineProtocolLiteral('missing_alt'),
        defineProtocolLiteral('low_resolution_image'), defineProtocolLiteral('invalid_parameter_binding'),
    ]),
    severity: defineProtocolUnion([defineProtocolLiteral('error'), defineProtocolLiteral('warning')]),
    frameId: defineProtocolString(),
    nodeId: defineProtocolString(),
    message: defineProtocolString(),
}, closed);
const count = defineProtocolNumber({ integer: true, minimum: 0, maximum: Number.MAX_SAFE_INTEGER });

/** Design's lint result, also carried with an image during the transient Social Composer handoff. */
export const DesignLintResultV1Schema = /* @__PURE__ */ defineProtocolObject({
    // Earlier render workers returned issues and counts only.
    checks: defineProtocolObject({ contrast: checkState, safeZone: checkState, imageResolution: checkState, altText: checkState }, closed).optional(),
    issues: defineProtocolArray(issue),
    summary: defineProtocolObject({ errors: count, warnings: count }, closed),
}, { policy: 'additive-open/drop' });
