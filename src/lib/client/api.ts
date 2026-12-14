/**
 * Requests from the browser to the board's own API (/api/…). Every endpoint answers JSON with
 * `{ ok: true, … }` or `{ ok: false, error }`; these helpers never throw.
 */

/** An answer from the board's API: `{ ok: true, … }`, or why not */
export type ApiResult<T> =
	| { ok: true; body: T }
	| { ok: false; status: number; error: string | null; body: Partial<T> | null; network: boolean };

/**
 * One request to the board's own API. GET asks for fresh JSON; anything else sends `payload` as JSON.
 * Every endpoint answers `{ ok, error? }`; a body without `ok: true` is a refusal.
 */
export async function api<T extends object>(url: string, method = 'GET', payload?: unknown): Promise<ApiResult<T>> {
	try {
		const res = await fetch(
			url,
			method === 'GET'
				? { headers: { accept: 'application/json' }, cache: 'no-store' }
				: { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) }
		);
		const body = (await res.json().catch(() => null)) as (T & { ok?: boolean; error?: string }) | null;
		if (!res.ok || !body?.ok) return { ok: false, status: res.status, error: body?.error ?? null, body, network: false };
		return { ok: true, body };
	} catch {
		return { ok: false, status: 0, error: null, body: null, network: true };
	}
}

export const UNREACHABLE = "Couldn't reach the board server.";

/** What to tell the user about a failed request: the server's reason, or `what` with the HTTP status. */
export function failText(r: { status: number; error: string | null; network: boolean }, what: string): string {
	return r.network ? UNREACHABLE : (r.error ?? `${what} (HTTP ${r.status})`);
}
