function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/** Shared chronological prefix for application logs and detached stderr. */
export function createTimestampForFilename(date: Date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}-${pad2(date.getHours())}-${pad2(date.getMinutes())}-${pad2(date.getSeconds())}-pid-${process.pid}`;
}
