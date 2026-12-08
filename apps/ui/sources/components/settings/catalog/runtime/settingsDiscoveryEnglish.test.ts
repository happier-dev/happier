import { it } from 'vitest';
import { checkSettingsDiscoveryEnglish } from '../../../../../scripts/generateSettingsDiscoveryEnglish';

it('keeps the portable settings search labels in sync with the English UI locale', checkSettingsDiscoveryEnglish);
