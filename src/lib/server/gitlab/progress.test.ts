import { describe, expect, it } from 'vitest';
import { STATUS } from '$lib/testing/factory';
import { inProgressSince, statusSetBy } from './progress';

const statuses = [...STATUS.options!, { id: 's-review', label: 'In review', position: 5, category: 'inProgress' as const }];
const sys = (body: string, createdAt: string) => ({ body, createdAt, system: true });

describe('statusSetBy', () => {
	it('reads the status a system note set, whatever the wording around it', () => {
		expect(statusSetBy('set status to **In progress**', statuses)?.id).toBe('s-doing');
		expect(statusSetBy('changed status from **To do** to **In progress**', statuses)?.id).toBe('s-doing');
		expect(statusSetBy('set status to To do', statuses)?.id).toBe('s-todo');
		expect(statusSetBy("set status to **Won't do**", statuses)?.id).toBe('s-nope');
		expect(statusSetBy('SET STATUS TO in review', statuses)?.id).toBe('s-review');
	});
	it('ignores notes that are not status changes', () => {
		expect(statusSetBy('assigned to @alex', statuses)).toBeNull();
		expect(statusSetBy('set status to Something else', statuses)).toBeNull();
		expect(statusSetBy('In progress was mentioned without the word', statuses)).toBeNull();
	});
});

describe('inProgressSince', () => {
	it('is when the current stretch in the In progress category began', () => {
		const notes = [
			sys('set status to **In review**', '2026-11-20T10:00:00Z'),
			sys('set status to **In progress**', '2026-11-01T10:00:00Z'),
			sys('set status to **To do**', '2026-11-10T10:00:00Z'),
			sys('set status to **In progress**', '2026-11-15T10:00:00Z'),
			{ body: 'set status to To do (a comment, not activity)', createdAt: '2026-11-25T00:00:00Z', system: false }
		];
		// Nov 1 started, Nov 10 back to To do, Nov 15 started again; In review on Nov 20 keeps it going
		expect(inProgressSince(notes, statuses)).toBe('2026-11-15T10:00:00Z');
	});
	it('is null when the activity says nothing, or the item left the category last', () => {
		expect(inProgressSince([], statuses)).toBeNull();
		expect(inProgressSince([sys('set status to In progress', '2026-11-01T00:00:00Z'), sys('set status to Done', '2026-11-02T00:00:00Z')], statuses)).toBeNull();
	});
});
