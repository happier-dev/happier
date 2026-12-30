/** Browser code carried in the same host-owned bootstrap on web and native. */
export const VISUAL_SNAPSHOT_CAPTURE_GUEST_SCRIPT = String.raw`
(() => {
    const htmlNamespace = 'http://www.w3.org/1999/xhtml';
    const svgNamespace = 'http://www.w3.org/2000/svg';
    const xlinkNamespace = 'http://www.w3.org/1999/xlink';
    const discardedElements = new Set([
        'base', 'script', 'noscript', 'template', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet',
    ]);
    const imageLayout = [
        'display', 'box-sizing', 'width', 'height', 'margin', 'padding', 'border', 'vertical-align',
        'position', 'inset', 'float', 'transform', 'transform-origin', 'visibility',
    ];
    const isInlineImage = (url) => /^data:image\//i.test(url);

    function snapshotPicture(source, copy, target, url, alternative, missing) {
        const picture = target.createElement(missing ? 'span' : 'img');
        for (const attribute of copy.attributes) picture.setAttribute(attribute.name, attribute.value);
        picture.removeAttribute('srcset');
        picture.removeAttribute('sizes');
        picture.removeAttribute('loading');
        if (missing) {
            picture.removeAttribute('src');
            picture.removeAttribute('alt');
            picture.setAttribute('role', 'img');
            if (alternative) {
                picture.setAttribute('aria-label', alternative);
                picture.textContent = alternative;
            }
        } else {
            picture.src = url;
            picture.alt = alternative;
        }

        // Replacing a canvas or image changes which tag selectors apply to it.
        const rendered = getComputedStyle(source);
        for (const property of imageLayout) {
            picture.style.setProperty(property, rendered.getPropertyValue(property));
        }
        if (rendered.display === 'inline') picture.style.display = 'inline-block';
        copy.replaceWith(picture);
    }

    function snapshotStyles(source, copy, target) {
        if (source.sheet?.disabled) {
            copy.remove();
            return;
        }
        try {
            if (source.sheet) {
                const css = Array.from(source.sheet.cssRules, rule => rule.cssText).join('\n');
                if (source.localName === 'style') {
                    copy.textContent = css;
                } else {
                    const style = target.createElement('style');
                    style.media = source.media;
                    style.textContent = css;
                    copy.replaceWith(style);
                }
                return;
            }
        } catch (error) {
            // The browser may deny CSSOM reads of an opaque stylesheet.
            if (error?.name !== 'SecurityError') throw error;
        }
        if (source.localName === 'link' && !/^data:text\/css(?:[;,])/i.test(source.getAttribute('href') || '')) copy.remove();
    }

    return function captureVisualSnapshot() {
        // A detached document keeps author-defined elements out of the copy operation.
        const target = document.implementation.createHTMLDocument('');
        const root = target.importNode(document.documentElement, true);
        let unavailablePlaces = 0;
        const pairs = [[document.documentElement, root]];

        for (const [source, copy] of pairs) {
            const tag = source.localName;
            if (discardedElements.has(tag) || (tag === 'meta' && source.hasAttribute('http-equiv'))) {
                copy.remove();
                continue;
            }

            for (const attribute of Array.from(copy.attributes)) {
                if (/^on/i.test(attribute.localName)) copy.removeAttributeNode(attribute);
            }

            if (source.namespaceURI === htmlNamespace) {
                if (tag === 'input') {
                    // Capture the visible representation of masked fields and leave file controls inert.
                    if (source.type === 'password') copy.setAttribute('value', '•'.repeat(source.value.length));
                    else if (source.type !== 'file') copy.setAttribute('value', source.value);
                    if (source.type === 'checkbox' || source.type === 'radio') copy.toggleAttribute('checked', source.checked);
                } else if (tag === 'textarea') {
                    copy.textContent = source.value;
                } else if (tag === 'option') {
                    copy.toggleAttribute('selected', source.selected);
                } else if (tag === 'img' || tag === 'canvas') {
                    const alternative = source.getAttribute('alt') || source.getAttribute('aria-label') || source.getAttribute('title') || '';
                    if (tag === 'img') {
                        const url = source.currentSrc || source.getAttribute('src') || '';
                        if (!url || isInlineImage(url)) {
                            if (url) copy.setAttribute('src', url);
                            copy.removeAttribute('srcset');
                            copy.removeAttribute('sizes');
                            copy.removeAttribute('loading');
                        } else {
                            snapshotPicture(source, copy, target, '', alternative, true);
                            unavailablePlaces++;
                        }
                    } else {
                        let url = '';
                        try {
                            url = source.toDataURL();
                        } catch (error) {
                            if (error?.name !== 'SecurityError') throw error;
                        }
                        const missing = !isInlineImage(url);
                        snapshotPicture(source, copy, target, url, alternative, missing);
                        if (missing) unavailablePlaces++;
                    }
                    continue;
                } else if (tag === 'source' && source.parentElement?.localName === 'picture') {
                    copy.remove();
                    continue;
                }
            }

            if (tag === 'style' || (tag === 'link' && source.relList?.contains('stylesheet'))) {
                snapshotStyles(source, copy, target);
                continue;
            }
            if (tag === 'link') {
                copy.remove();
                continue;
            }

            if (tag === 'a' || tag === 'area') {
                // Absolute HTTP(S) links can also be projected into the text alternative.
                const href = source.getAttribute('href') || source.getAttributeNS(xlinkNamespace, 'href');
                let url;
                if (href && !href.startsWith('#')) {
                    try { url = new URL(href, document.baseURI); } catch { }
                }
                copy.removeAttributeNS(xlinkNamespace, 'href');
                if (url?.protocol === 'https:' || url?.protocol === 'http:') copy.setAttribute('href', url.href);
                else if (href?.startsWith('#')) copy.setAttribute('href', href);
                else copy.removeAttribute('href');
            } else if (source.namespaceURI === svgNamespace && (tag === 'image' || tag === 'feImage')) {
                const url = source.getAttribute('href') || source.getAttributeNS(xlinkNamespace, 'href');
                if (url && !url.startsWith('#') && !isInlineImage(url)) {
                    // The SVG element retains its geometry and any title or aria label.
                    copy.removeAttribute('href');
                    copy.removeAttributeNS(xlinkNamespace, 'href');
                    unavailablePlaces++;
                }
            }

            for (
                let liveChild = source.firstElementChild, copiedChild = copy.firstElementChild;
                liveChild && copiedChild;
                liveChild = liveChild.nextElementSibling, copiedChild = copiedChild.nextElementSibling
            ) {
                pairs.push([liveChild, copiedChild]);
            }
        }

        for (const sheet of document.adoptedStyleSheets || []) {
            if (sheet.disabled) continue;
            const style = target.createElement('style');
            style.media = sheet.media.mediaText;
            style.textContent = Array.from(sheet.cssRules, rule => rule.cssText).join('\n');
            root.querySelector('head')?.append(style);
        }
        return { html: '<!doctype html>' + root.outerHTML, unavailablePlaces };
    };
})()
`;
