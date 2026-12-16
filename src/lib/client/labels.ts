/**
 * The browser side of /api/labels (src/lib/server/write/labels.ts): one function per request, each
 * answering `{ ok: true, … }` or `{ ok: false, error }` with a message ready to show. Never throws.
 */
import { api, UNREACHABLE } from './api';
import type { LabelNamespace, LabelNamespaceKey, ManagedLabel } from '$lib/labels';

export type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

export interface LabelList {
	namespaces: LabelNamespace[];
	namespace: LabelNamespaceKey;
	labels: ManagedLabel[];
	capped: boolean;
}

async function call<T extends object>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', query: string, body?: unknown): Promise<Result<T>> {
	const r = await api<T>(`/api/labels${query}`, method, body);
	if (r.ok) return { ...r.body, ok: true };
	return { ok: false, error: r.network ? `${UNREACHABLE} Check your connection and try again.` : (r.error ?? `The board server answered ${r.status}.`) };
}

export const listLabels = (namespace: LabelNamespaceKey) => call<LabelList>('GET', `?namespace=${encodeURIComponent(namespace)}`);

export const createLabel = (input: { namespace: LabelNamespaceKey; name: string; color: string; description?: string }) =>
	call<{ label: ManagedLabel }>('POST', '', input);

export const updateLabel = (input: { namespace: LabelNamespaceKey; labelId: number; name?: string; color?: string; description?: string }) =>
	call<{ label: ManagedLabel }>('PATCH', '', input);

export const deleteLabel = (input: { namespace: LabelNamespaceKey; labelId: number }) => call<{ deleted: number }>('DELETE', '', input);
