export const PALETTE_SIZE = 12;
export function clusterHue(clusterId: string, allClusterIds: string[]): string {
  const i = [...allClusterIds].sort().indexOf(clusterId);
  return `var(--c${(i < 0 ? 0 : i) % PALETTE_SIZE})`;
}
