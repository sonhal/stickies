/**
 * Deleting a work item (any type, epics too): `{ itemId }` → the allowlisted workItemDelete.
 *
 * Same path as the other writes: the route runs guardWrite first (signed-in user, or the kiosk
 * when KIOSK_EDIT is on, as for every other edit; same origin, JSON, rate limit), then the item
 * must be on the viewer's own board. The id sent to GitLab is the one from the board, not the
 * browser's string. The board's `canDelete` hint is NOT checked here: GitLab decides with the
 * viewer's token (normally only project Owners may delete; for the kiosk, GITLAB_TOKEN's role),
 * and a refusal comes back as 403 "You don't have permission…".
 *
 * Children: GitLab removes the parent links along with the parent, so issues and tasks under the
 * deleted item stay, without a parent. The cache and the browser clear their parent at once; the
 * next refresh shows anything else GitLab did (see the README).
 */
import * as v from 'valibot';
import type { WorkItem } from '$lib/fields/types';
import type { Session } from '../session';
import { serverConfig } from '../config';
import { credentialFor, graphql } from '../gitlab/client';
import { removeCachedItem } from '../gitlab/load';
import { deleteOutcome } from '../gitlab/mutations';
import { deleteWorkItemMutation } from '../gitlab/queries';
import { answer, boardForWrite, guarded, ItemIdSchema, NOT_ON_BOARD, refuse } from './respond';
import type { WriteError } from './validate';

const DeleteSchema = v.strictObject({ itemId: ItemIdSchema });

export interface DeletePlan {
	ok: true;
	item: WorkItem;
	input: { id: string };
}

/** Pure; unit-tested. */
export function planDelete(raw: unknown, items: WorkItem[]): DeletePlan | WriteError {
	const parsed = v.safeParse(DeleteSchema, raw);
	if (!parsed.success) return { ok: false, status: 400, error: 'Invalid request' };
	const item = items.find((i) => i.id === parsed.output.itemId);
	if (!item) return { ok: false, status: 404, error: NOT_ON_BOARD };
	return { ok: true, item, input: { id: item.id } };
}

export async function executeDelete(session: Session, body: unknown) {
	const b = await boardForWrite(session);
	if (b.error) return b.error;
	const plan = planDelete(body, b.board.items);
	if (!plan.ok) return refuse(plan.error, plan.status);

	return guarded(
		'[write] delete',
		'Unexpected error while deleting.',
		async () => {
			const cfg = serverConfig();
			const { data, errors } = await graphql<{ workItemDelete?: { errors?: string[] | null } | null }>(
				cfg,
				credentialFor(session, cfg),
				deleteWorkItemMutation,
				{ input: plan.input }
			);
			const outcome = deleteOutcome(data.workItemDelete, errors);
			if (!outcome.ok) {
				console.warn('[write] delete rejected by GitLab:', outcome.log);
				return refuse(outcome.error, outcome.status);
			}
			removeCachedItem(session, plan.item.id);
			return answer({ ok: true });
		},
		"You don't have permission to delete this in GitLab."
	);
}
