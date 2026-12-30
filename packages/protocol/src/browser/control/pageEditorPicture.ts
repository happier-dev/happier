/** The finite capture observes the installed visitor loader settling this synthetic version. */
export const PAGE_EDITOR_PICTURE_KEY = '__happier_page_picture__';
export const PAGE_EDITOR_PICTURE_EVENT = 'happier:page-picture';

export const pageEditorInstalledTagsExpression = `JSON.stringify(Array.from(
    document.querySelectorAll('script[src][data-versions-url]'),
    tag => [new URL(tag.getAttribute('data-versions-url'), document.baseURI).href, tag.src]
))`;
