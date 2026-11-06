/** 1234 → "1.2k", 1234567 → "1.2M"; null → "?". The unit is chosen after rounding, so 999950 is "1M", not "1000k". */
export function fmtCount(n: number | null | undefined): string {
  if (n === null || n === undefined) return '?';
  if (n < 1000) return String(n);
  const units = ['k', 'M', 'G'];
  let v = n / 1e3;
  let u = 0;
  while (u < units.length - 1 && Number(v.toFixed(1)) >= 1000) {
    v /= 1e3;
    u++;
  }
  return `${v.toFixed(1).replace(/\.0$/, '')}${units[u]}`;
}

/** Bytes in the largest whole unit: 8192 → "8 KB", 1.5 GB → "1.5 GB"; null → "?". */
export function fmtBytes(n: number | null | undefined): string {
  if (n === null || n === undefined) return '?';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let u = 0;
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024;
    u++;
  }
  return `${u === 0 ? v : v.toFixed(1).replace(/\.0$/, '')} ${units[u]}`;
}
