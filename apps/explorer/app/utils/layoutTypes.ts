import type { ElkNode, ElkExtendedEdge, ElkPort } from 'elkjs/lib/elk-api';
export type { ElkNode, ElkExtendedEdge, ElkPort };
export interface LayoutRequest { id: string; graph: ElkNode }
export interface LayoutResult { id: string; graph: ElkNode; ms: number; fallback: boolean }
