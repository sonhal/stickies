import { executeDelete } from '$lib/server/write/delete';
import { writeRoute } from '$lib/server/write/respond';

/**
 * POST { itemId } → deletes one item in GitLab. See src/lib/server/write/delete.ts.
 * The kiosk may too when KIOSK_EDIT is on, like every other edit of an item.
 */
export const POST = writeRoute(executeDelete, { kiosk: true });
