import { executeUpdate } from '$lib/server/write/execute';
import { writeRoute } from '$lib/server/write/respond';

/** POST { itemId, field, value } → updates one field of one item. See src/lib/server/write/validate.ts. */
export const POST = writeRoute(executeUpdate, { kiosk: true });
