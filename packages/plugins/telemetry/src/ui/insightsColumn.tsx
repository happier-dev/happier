import type { RenderSurface } from '@happier-dev/plugin-sdk/ui';
import { defineUiSurface } from '@happier-dev/plugin-ui';
import * as React from 'react';

import { InsightsSurface } from './insightsSurface.js';

export const renderSurface: RenderSurface = defineUiSurface(context => <InsightsSurface placement="column" subPath={context.subPath ?? ''} />);
