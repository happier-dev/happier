export async function readDesignIllustrationsCatalogText(): Promise<string> {
    const { default: catalog } = await import('../../../../packages/plugins/design/src/registry/illustrations.json');
    return JSON.stringify(catalog);
}
