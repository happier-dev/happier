import { buildPluginUiThemeCssVariables } from '@happier-dev/plugin-sdk/ui/client';

import { BUNDLED_FONTS, WEB_VARIABLE_FACE_WEIGHTS } from '@/constants/bundledFonts';

import { HOSTED_INTER_WOFF2_BASE64 } from './hostedInterFont';

type ThemeSnapshot = Parameters<typeof buildPluginUiThemeCssVariables>[0];

const { regular, medium, semiBold } = BUNDLED_FONTS.inter.faces;

/**
 * The text families a hosted page falls back to. The theme snapshot names a family only when the person's theme chooses
 * one, and those land inline on the root, over this. The names come from the SDK's own projection.
 */
function defaultFamilyCss(): string {
    const role = { fontSize: 0, lineHeight: 0, fontWeight: '400', fontFamily: regular.family };
    const variables = buildPluginUiThemeCssVariables({
        colors: {}, spacing: {}, radii: {},
        typography: { body: role, reading: role, label: role, title: role, caption: role },
    } as unknown as ThemeSnapshot);
    const families = Object.entries(variables).filter(([name]) => name.endsWith('-family'));
    return `:root{${families.map(([name, family]) => `${name}:${family}`).join(';')}}`;
}

/**
 * Runs in the guest before its own code and gives the page the App's Inter under the names the host uses. One file
 * serves every upright face; a page that asks for regular draws it at the App's regular weight. A face loads only once
 * the page uses it.
 */
export function buildHostedInterFaceScript(): string {
    const families = [regular.family, medium.family, semiBold.family];
    const source = `url(data:font/woff2;base64,${HOSTED_INTER_WOFF2_BASE64})`;
    const stylesheet = `data:text/css;charset=utf-8,${encodeURIComponent(defaultFamilyCss())}`;
    return `(()=>{const s=${JSON.stringify(source)};for(const f of ${JSON.stringify(families)})`
        + `document.fonts.add(new FontFace(f,s,{weight:"${WEB_VARIABLE_FACE_WEIGHTS.regular} 700"}));`
        + 'const l=document.createElement("link");l.rel="stylesheet";'
        + `l.href=${JSON.stringify(stylesheet)};document.head.prepend(l)})();\n`;
}
