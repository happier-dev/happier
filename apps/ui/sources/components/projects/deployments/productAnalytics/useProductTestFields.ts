import * as React from 'react';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { t } from '@/text';

import { useDeploymentChanges } from '../versions/useDeploymentVersions';
import type { ProductFilter } from './productAnalyticsModel';
import { productTestFilterOptions, type ProductTestFields } from './productFilters';

const NO_FIELDS: ProductTestFields = Object.freeze({});

/** The tests of one Environment as a filter of Product, and the versions of the test that is chosen. */
export function useProductTestFields(lifetime: ServerAccountScopeLifetime | null, projectSourceId: string | null, environmentId: string | null,
    filters: readonly ProductFilter[], active: boolean): ProductTestFields {
    const demand = React.useMemo(() => ({ mounted: true, visible: active, focused: active }), [active]);
    const { items } = useDeploymentChanges(lifetime, { projectSourceId }, demand);
    return React.useMemo(() => {
        if (environmentId === null) return NO_FIELDS;
        const { test, version } = productTestFilterOptions(items, environmentId, filters);
        // Before the first test there is nothing to choose, unless a link already did.
        if (test.length === 0 && !filters.some(({ dimension }) => dimension === 'test')) return NO_FIELDS;
        return { test: { label: t('visitorVersions.oneTest'), options: test }, version: { label: t('visitorVersions.oneVersion'), options: version } };
    }, [environmentId, filters, items]);
}
