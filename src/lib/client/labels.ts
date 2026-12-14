/**
 * The browser side of /api/labels (src/lib/server/write/labels.ts): one function per request, each
 * answering `{ ok: true, … }` or `{ ok: false, error }` with a message ready to show. Never throws.
 */
import type { LabelNamespace, LabelNamespaceKey, ManagedLabel } from '$lib/labels';

export type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

export interface LabelList {
	namespaces: LabelNamespace[];
	namespace: LabelNamespaceKey;
	labels: ManagedLabel[];
	capped: boolean;
}

async function call<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', query: string, body?: unknown): Promise<Result<T>> {
	try {
		const res = await fetch(`/api/labels${query}`, {
			method,
			headers: body === undefined ? { accept: 'application/json' } : { 'content-type': 'application/json', accept: 'application/json' },
			body: body === undefined ? undefined : JSON.stringify(body),
			cache: 'no-store'
		});
		const json = (await res.json().catch(() => null)) as Result<T> | null;
		if (json && typeof json === 'object' && 'ok' in json) return json;
		return { ok: false, error: `The board server answered ${res.status}.` };
	} catch {
		return { ok: false, error: "Couldn't reach the board server. Check your connection and try again." };
	}
}

export const listLabels = (namespace: LabelNamespaceKey) => call<LabelList>('GET', `?namespace=${encodeURIComponent(namespace)}`);

export const createLabel = (input: { namespace: LabelNamespaceKey; name: string; color: string; description?: string }) =>
	call<{ label: ManagedLabel }>('POST', '', input);

export const updateLabel = (input: { namespace: LabelNamespaceKey; labelId: number; name?: string; color?: string; description?: string }) =>
	call<{ label: ManagedLabel }>('PATCH', '', input);

export const deleteLabel = (input: { namespace: LabelNamespaceKey; labelId: number }) => call<{ deleted: number }>('DELETE', '', input);
