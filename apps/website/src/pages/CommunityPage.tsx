import { EditorialFeaturePage } from '../r11/components/EditorialFeaturePage';
import community from '../r11/data/community.js';

/** /community: everybody is welcome, and what each of them makes helps somebody else (r11/data/community.js). It exists in English only (routes.tsx). */
export function CommunityPage() {
    return <EditorialFeaturePage slug="community" data={community} />;
}
