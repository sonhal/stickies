import { executeCreate } from '$lib/server/write/execute';
import { writeRoute } from '$lib/server/write/respond';

/** POST { title, projectId, type?, parentId?, description?, values? } → creates an item. */
export const POST = writeRoute(executeCreate, { kiosk: true });
