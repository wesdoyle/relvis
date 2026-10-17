/** A cluster's display name: the reader's rename if there is one, else the extracted name. */
export function clusterLabel(cluster: { id: string; name: string }, clusterNames?: Record<string, string>): string {
  return clusterNames?.[cluster.id] ?? cluster.name;
}
