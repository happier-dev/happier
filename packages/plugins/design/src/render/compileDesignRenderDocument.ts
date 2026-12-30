import { serializeDesignSvgDocument } from '../artifacts/designExport.js';
import {
    projectDesignFrameReferences, serializeDesignAttributes, serializeDesignFontFaces, serializeDesignInlineStyles,
    serializeDesignMarkup, serializeDesignStyleBlock,
} from '../artifacts/designCode.js';
import type { DesignPackageAssetV1, DesignPackageFontFaceV1 } from '../artifacts/designPackageV1.js';
import type { DesignStylesV1 } from '../artifacts/designMarkup.js';
import type { DesignFrameV1 } from '../artifacts/designWorkV1.js';
import { DESIGN_FRAME_ATTRIBUTE } from './designFrameSizing.js';
import { DESIGN_FRAME_ISOLATION_CSS, DESIGN_LAYER_ATTRIBUTE, designFrameQueryCss, designFrameRootStyles } from './renderDesignFrame.js';

type DesignRenderDocumentInput = Readonly<{
    frame: DesignFrameV1;
    viewport: Readonly<{ width: number; height: number }>;
    tokens: DesignStylesV1;
    assets?: ReadonlyMap<string, DesignPackageAssetV1>;
    fontFaces?: readonly DesignPackageFontFaceV1[];
}>;

function compileDesignFrameHost(input: DesignRenderDocumentInput): string {
    const frame = projectDesignFrameReferences(input.frame);
    const layerHtml = serializeDesignMarkup(frame.layerTree, {
        ...input, layerIdAttribute: DESIGN_LAYER_ATTRIBUTE,
    });
    const authorCss = serializeDesignStyleBlock(designFrameQueryCss(frame.stylesheet));
    const { width, height } = input.viewport;
    const style = serializeDesignInlineStyles(designFrameRootStyles({ width, height, tokens: input.tokens, frame: input.frame }));
    return `<div data-sc-finite-host style="width:${width}px;height:${height}px"><template shadowrootmode="open">`
        + `<style>${DESIGN_FRAME_ISOLATION_CSS}</style><style>${authorCss}</style>`
        + `<div ${DESIGN_FRAME_ATTRIBUTE}${serializeDesignAttributes({ style })}>${layerHtml}</div></template></div>`;
}

function renderDocument(body: string, css: string, input: DesignRenderDocumentInput) {
    return `<!doctype html><meta charset="utf-8"><style>body{margin:0}${serializeDesignFontFaces(input)}${css}</style>${body}`;
}

/** The Artifact parser validates tags, attributes and styles before these inert documents are compiled. */
export function compileDesignRenderDocument(input: DesignRenderDocumentInput): string {
    return renderDocument(compileDesignFrameHost(input), '', input);
}

export function compileDesignPrintDocument(inputs: readonly [DesignRenderDocumentInput, ...DesignRenderDocumentInput[]]): string {
    const css = inputs.map(({ viewport: { width, height } }, index) =>
        `@page design-${index}{size:${width}px ${height}px;margin:0}`).join('');
    const body = inputs.map((input, index) =>
        `<section style="page:design-${index};height:${input.viewport.height}px;overflow:clip">${compileDesignFrameHost(input)}</section>`).join('');
    return renderDocument(body, css, inputs[0]);
}

/** Compile the same isolated frame for rasterization by the mounted browser's canvas. */
export function compileDesignRenderSvg(input: DesignRenderDocumentInput): string {
    const { tokens, viewport: { width, height } } = input;
    const frame = projectDesignFrameReferences(input.frame);
    const hostStyle = `all:initial;display:block;position:relative;contain:strict;overflow:clip;container-type:size;width:${width}px;height:${height}px`;
    const frameStyle = serializeDesignInlineStyles(designFrameRootStyles({ width, height, tokens, frame }));
    const css = `${serializeDesignFontFaces(input)}${DESIGN_FRAME_ISOLATION_CSS}
${designFrameQueryCss(frame.stylesheet)}`;
    return serializeDesignSvgDocument({ ...input, frame }, css, frameStyle, hostStyle);
}
