import { EditorialFeaturePage } from '../r11/components/EditorialFeaturePage';
import securityData from '../r11/data/security.js';

/** /security in English. Its story, its exact part and the rules for its words are in r11/data/security.js; every other language has pages/SecurityPage. */
export function R11SecurityPage() {
    return <EditorialFeaturePage slug="security" data={securityData} />;
}
