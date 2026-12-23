import { createRoot } from 'react-dom/client';
import type { RegistryAssetPackPayloadV1 } from '@happier-dev/protocol/registries';

import {
    STORE_PACK_PICTURE_SIZE,
    storePackPictureUri,
    useStoreAssetPackGallery,
} from '../../../ui/sources/components/store/storeAssetPackGalleryModel';

function CommunityAssetPackGallery({ pack }: Readonly<{ pack: RegistryAssetPackPayloadV1 }>) {
    const { items, canExpand, expand } = useStoreAssetPackGallery(pack);
    return (
        <div className="store-pack-gallery">
            <ul className="store-pack-gallery__grid" role="list">
                {items.map(asset => <li key={asset.id}>
                    <figure>
                        <img src={storePackPictureUri(asset)} {...STORE_PACK_PICTURE_SIZE} alt="" decoding="async" loading="lazy" />
                        <figcaption>{asset.label}</figcaption>
                    </figure>
                </li>)}
            </ul>
            {canExpand ? <button className="btn btn--ghost" type="button" onClick={expand}>Show all {pack.items.length}</button> : null}
        </div>
    );
}

export function mountCommunityAssetPackGallery(container: HTMLElement, pack: RegistryAssetPackPayloadV1): () => void {
    const mount = container.ownerDocument.createElement('div');
    mount.className = 'store-pack-gallery-mount';
    container.replaceChildren(mount);
    const root = createRoot(mount);
    root.render(<CommunityAssetPackGallery pack={pack} />);
    return () => {
        root.unmount();
        mount.remove();
    };
}
