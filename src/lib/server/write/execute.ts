/**
 * Runs a validated write against GitLab with the user's own token, then updates the viewer's
 * cache entry in place (no full refetch). GitLab still enforces permissions.
 */
import type { WorkItem } from '$lib/fields/types';
import { serverConfig } from '../config';
import type { Session } from '../session';
import { credentialFor, graphql } from '../gitlab/client';
import { capabilitiesFor, updateCachedItem } from '../gitlab/load';
import { mutationOutcome } from '../gitlab/mutations';
import type { RawWorkItem } from '../gitlab/normalize';
import { createWorkItemMutation, updateWorkItemMutation } from '../gitlab/queries';
import { planCreate, planUpdate } from './validate';
import { descriptionVersion, fetchDescription } from './description';
import { answer, boardForWrite, guarded } from './respond';

interface Payload {
	errors?: string[] | null;
	workItem?: RawWorkItem | null;
}

/** `conflict`: a description changed in GitLab after the editor loaded it (409) */
export type WriteResponse = { ok: true; item: WorkItem } | { ok: false; error: string; conflict?: true };

const reply = (body: WriteResponse, status = 200) => answer(body, status);

const FORBIDDEN = "You don't have permission to change this in GitLab.";

function run(session: Session, kind: 'update' | 'create', input: Record<string, unknown>) {
	return guarded(
		'[write]',
		'Unexpected error while saving.',
		async () => {
			const cfg = serverConfig();
			const caps = await capabilitiesFor(session);
			const doc = kind === 'update' ? updateWorkItemMutation(caps) : createWorkItemMutation(caps);
			const { data, errors: topLevel } = await graphql<Record<string, Payload | null>>(cfg, credentialFor(session, cfg), doc, { input });
			const outcome = mutationOutcome(data[kind === 'update' ? 'workItemUpdate' : 'workItemCreate'], topLevel);
			if (!outcome.ok) {
				console.warn(`[write] ${kind} rejected by GitLab:`, outcome.log);
				return reply({ ok: false, error: outcome.error }, outcome.status);
			}
			return reply({ ok: true, item: updateCachedItem(session, outcome.workItem) });
		},
		FORBIDDEN
	);
}

export async function executeUpdate(session: Session, body: unknown) {
	const b = await boardForWrite(session);
	if (b.error) return b.error;
	const plan = planUpdate(body, b.board.registry, b.board.items);
	if (!plan.ok) return reply({ ok: false, error: plan.error }, plan.status);
	if (!plan.baseVersion) return run(session, 'update', plan.input);
	return guarded('[write]', 'Unexpected error while saving.', async () => {
		// Don't save over a description someone changed after this editor loaded it
		const current = await fetchDescription(session, plan.item.id);
		if (descriptionVersion(current) !== plan.baseVersion) {
			const error = 'Someone changed this description in GitLab while you were editing. Your text has not been saved.';
			return reply({ ok: false, conflict: true, error }, 409);
		}
		return run(session, 'update', plan.input);
	});
}

export async function executeCreate(session: Session, body: unknown) {
	const b = await boardForWrite(session);
	if (b.error) return b.error;
	// The group path comes from the loaded board (GITLAB_GROUP resolved to a path), never from the request.
	const plan = planCreate(body, b.board.registry, b.board.items, b.board.groupLabel);
	if (!plan.ok) return reply({ ok: false, error: plan.error }, plan.status);
	return run(session, 'create', plan.input);
}
