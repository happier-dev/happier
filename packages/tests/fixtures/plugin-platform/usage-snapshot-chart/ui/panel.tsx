import * as React from 'react';
import {BurnUpChart, Card, StackedSeriesChart, Text, UsageDailyChart, defineUiSurface, usePluginTheme, type HappierSeries} from '@happier-dev/plugin-ui';

const points = (count: number, value: (index: number) => number | null, stride = 1) =>
  Array.from({length: count}, (_, index) => ({id: 'p'+index*stride, x: index*stride, y: value(index)}));
const dense: HappierSeries = {id:'dense',label:'Dense',points:points(300_001, index => index === 300_000 ? 991_003 : index % 167)};
const short: HappierSeries = {id:'daily',label:'Daily',points:points(31, index => (index + 1) * 317)};
const asymmetric: HappierSeries = {id:'offset',label:'Asymmetric',points:points(12, index => index === 7 ? 27_013 : index * 71, 2)};
const sparse: HappierSeries = {id:'sparse',label:'Sparse',points:points(31, index => index % 11 === 0 ? index * 101 + 7 : null)};
const format = (value: number) => String(value);

function PlacementPlots() {
  const theme = usePluginTheme();
  return <Card>
    <Text value="Placement chart fixture" variant="title" />
    <BurnUpChart theme={theme} label="Dense burn-up" series={[dense]} size="full"
      valuesLabel="Dense Values" formattedReadings={format} testID="placement-dense" />
    <StackedSeriesChart theme={theme} label="Asymmetric stacked" series={[short, asymmetric]} variant="bar" size="tile"
      valuesLabel="Asymmetric Values" formattedReadings={format} testID="placement-asymmetric" />
    <UsageDailyChart gap={8} testID="placement-sparse" chart={{label:'Sparse daily',series:[sparse],
      size:'tile',valuesLabel:'Sparse Values',formattedReadings:format}} />
    <StackedSeriesChart theme={theme} label="Sparse spark" series={[sparse]} variant="line" size="inline"
      fitLine decorative testID="placement-spark" />
  </Card>;
}
export const renderSurface: ReturnType<typeof defineUiSurface> = defineUiSurface(PlacementPlots);
