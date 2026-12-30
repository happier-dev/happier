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

    const partSelector = '[data-part]';
    const headingSelector = 'h1,h2,h3,h4,h5,h6';
    const hiddenParts = new Map();
    let authorParent = null;
    let authorOrder = [];
    let arrangement = null;
    let observer;
    let published = '';

    // Anchor each run of new parts to the nearest preceding part with a saved position.
    // Unknown saved ids never acquire a slot.
    function mergeOrder(author, preferred) {
        const known = new Set(preferred);
        const first = [];
        const following = new Map();
        let run = first;
        for (const part of author) {
            if (known.has(part)) {
                run = [];
                following.set(part, run);
            } else {
                run.push(part);
            }
        }
        return first.concat(preferred.filter(part => following.has(part)).flatMap(part => [part, ...following.get(part)]));
    }

    function showParts(parent, parts, order) {
        const next = new Set(parts);
        let index = 0;
        const children = Array.from(parent.childNodes, node => next.has(node) ? order[index++] : node);
        let anchor = null;
        for (let i = children.length - 1; i >= 0; i--) {
            const node = children[i];
            if (next.has(node) && node.nextSibling !== anchor) {
                if (typeof parent.moveBefore === 'function') parent.moveBefore(node, anchor);
                else parent.insertBefore(node, anchor);
            }
            anchor = node;
        }
    }

    function revealPart(part, style) {
        if (style.value) part.style.setProperty('display', style.value, style.priority);
        else part.style.removeProperty('display');
        hiddenParts.delete(part);
    }

    function readAndApply(moved = new Set()) {
        const parts = Array.from(document.querySelectorAll(partSelector));
        const parent = parts[0]?.parentElement;
        const byId = new Map(parts.map(part => [part.getAttribute('data-part'), part]));
        const valid = parent && !byId.has('') && byId.size === parts.length
            && parts.every(part => part.parentElement === parent && part.style);
        if (!valid) {
            if (authorParent?.isConnected) {
                const remaining = authorOrder.filter(part => part.parentElement === authorParent);
                showParts(authorParent, remaining, remaining);
            }
            for (const [part, style] of hiddenParts) revealPart(part, style);
            authorParent = null;
            authorOrder = [];
            observer?.takeRecords();
            return null;
        }
        authorOrder = authorParent === parent ? mergeOrder(parts, authorOrder.filter(part => !moved.has(part))) : parts;
        authorParent = parent;
        const preferred = Array.from(new Set(arrangement?.order || []), id => byId.get(id));
        const order = mergeOrder(authorOrder, preferred);
        const excluded = new Set((arrangement?.takenOut || []).map(id => byId.get(id)));
        for (const [part, style] of hiddenParts) if (!excluded.has(part)) revealPart(part, style);
        for (const part of order) {
            if (!excluded.has(part) || hiddenParts.has(part)) continue;
            hiddenParts.set(part, { value: part.style.getPropertyValue('display'), priority: part.style.getPropertyPriority('display') });
            part.style.setProperty('display', 'none', 'important');
        }
        showParts(parent, parts, order);
        observer?.takeRecords();
        return order.map(part => {
            const id = part.getAttribute('data-part');
            return { id, label: part.getAttribute('aria-label')?.trim() || part.querySelector(headingSelector)?.textContent?.trim() || id,
                takenOut: hiddenParts.has(part) };
        });
    }

    function changesParts(record) {
        const target = record.target.nodeType === 1 ? record.target : record.target.parentElement;
        if (record.type === 'attributes') return record.attributeName === 'data-part' || target.matches(partSelector);
        if (target?.closest(headingSelector)?.closest(partSelector)) return true;
        if (record.type !== 'childList') return false;
        const insidePart = target?.closest(partSelector);
        return [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1 &&
            (node.matches(partSelector) || node.querySelector(partSelector) ||
                (insidePart && (node.matches(headingSelector) || node.querySelector(headingSelector)))));
    }

    function applyPageArrangement(params, publish) {
        observer?.disconnect();
        observer = undefined;
        if (!params.watch) return null;
        arrangement = params.arrangement;
        observer = new MutationObserver(records => {
            if (!records.some(changesParts)) return;
            const moved = new Set(records.flatMap(record => Array.from(record.addedNodes).filter(node => node.parentElement === authorParent)));
            const parts = readAndApply(moved);
            const next = JSON.stringify(parts);
            if (next === published) return;
            published = next;
            publish(parts);
        });
        observer.observe(document, { subtree: true, childList: true, characterData: true,
            attributes: true, attributeFilter: ['data-part', 'aria-label'] });
        const parts = readAndApply();
        published = JSON.stringify(parts);
        return parts;
    }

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

    // The copy keeps the light or dark it was taken in, also for a reader whose own theme is the other one.
    function snapshotTheme(root) {
        const preferred = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
        for (const style of root.querySelectorAll('style')) {
            const keep = (css) => css.replace(/\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/gi,
                (_query, theme) => theme.toLowerCase() === preferred ? '(min-width: 0px)' : '(max-width: 0px)');
            style.textContent = keep(style.textContent);
            if (style.media) style.media = keep(style.media);
        }
        const shown = getComputedStyle(document.documentElement);
        const schemes = shown.colorScheme === 'normal'
            ? document.querySelector('meta[name="color-scheme" i]')?.content || 'light' : shown.colorScheme;
        root.style.colorScheme = /\bdark\b/.test(schemes) && (preferred === 'dark' || !/\blight\b/.test(schemes)) ? 'dark' : 'light';
        // The copy has no App theme to take its text colour from.
        root.style.color = shown.color;
        const transparent = 'rgba(0, 0, 0, 0)';
        if (shown.backgroundColor === transparent && shown.backgroundImage === 'none' && (!document.body
            || (getComputedStyle(document.body).backgroundColor === transparent && getComputedStyle(document.body).backgroundImage === 'none'))) {
            // The page let the App's surface show through.
            root.style.backgroundColor = shown.getPropertyValue('--happier-plugin-color-surface').trim() || 'Canvas';
        }
    }

    function captureVisualSnapshot() {
        // A detached document keeps author-defined elements out of the copy operation.
        const target = document.implementation.createHTMLDocument('');
        const root = target.importNode(document.documentElement, true);
        let unavailablePlaces = 0;
        const pairs = [[document.documentElement, root]];

        for (const [source, copy] of pairs) {
            const tag = source.localName;
            if (hiddenParts.has(source) || discardedElements.has(tag) || (tag === 'meta' && source.hasAttribute('http-equiv'))) {
                copy.remove();
                continue;
            }

            for (const attribute of Array.from(copy.attributes)) {
                if (/^on/i.test(attribute.localName)) copy.removeAttributeNode(attribute);
            }

            if (source.namespaceURI === htmlNamespace) {
                // A box of its own by style alone ("4 of 4" above "Black clay") must not run into its neighbour as words.
                // Beside such a box a space draws nothing, except where the page shows spaces as written.
                const style = getComputedStyle(source);
                if (document.body !== source && document.body?.contains(source) && !/^(?:inline|contents|none)/.test(style.display)
                    && !/pre|break-spaces/.test(getComputedStyle(source.parentElement).whiteSpace)) {
                    copy.before(' ');
                    copy.after(' ');
                }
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
        snapshotTheme(root);
        return { html: '<!doctype html>' + root.outerHTML, unavailablePlaces };
    }

    return { capture: captureVisualSnapshot, arrange: applyPageArrangement };
})()
`;
