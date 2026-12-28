const ROOT_DIV = /<div id="root">\s*<\/div>/;
const HEAD_OPEN = '<!--head-->';
const HEAD_CLOSE = '<!--/head-->';

/**
 * Fill the route slots shared by development and production HTML.
 *
 * @param {string} shell
 * @param {{ head: string, htmlLang: string, file: string }} route
 * @param {string} appHtml
 */
export function projectRouteHtml(shell, route, appHtml) {
    if (!ROOT_DIV.test(shell)) {
        throw new Error('index.html must contain an empty <div id="root"></div> to fill.');
    }

    const headStart = shell.indexOf(HEAD_OPEN);
    const headEnd = shell.indexOf(HEAD_CLOSE);
    if (headStart === -1 || headEnd === -1 || headEnd < headStart) {
        throw new Error(`index.html must contain ${HEAD_OPEN} … ${HEAD_CLOSE} around the per-route head tags.`);
    }

    let html =
        shell.slice(0, headStart) +
        HEAD_OPEN +
        '\n        ' +
        route.head +
        '\n        ' +
        shell.slice(headEnd);
    // A function replacement keeps dollar signs in rendered commands literal.
    html = html.replace(ROOT_DIV, () => `<div id="root">${appHtml}</div>`);

    if (route.htmlLang && route.htmlLang !== 'en') {
        const localized = html.replace(/<html([^>]*)\slang="[^"]*"/i, (_match, rest) => `<html${rest} lang="${route.htmlLang}"`);
        if (localized === html) {
            throw new Error(
                `could not set lang="${route.htmlLang}" on ${route.file} — index.html no longer has a <html lang="…"> to replace.`,
            );
        }
        html = localized;
    }
    return html;
}
