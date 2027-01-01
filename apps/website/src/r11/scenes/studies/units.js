// How a measured number is written under an experiment.
export const pc = (v) => `${v > 0 ? '+' : ''}${v}%`.replace('-', '−'),
  per = (v) => `${v}%`,
  usd = (v) => `$${v.toLocaleString('en')}`,
  times = (v) => `${v}×`,
  plain = (v) => `${v}`;
