import { invalidateCache } from '../../utils/schemaCache';
export default defineEventHandler(() => { invalidateCache(); return { ok: true }; });
