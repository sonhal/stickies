import type { ServerConfig } from '../config';
import type { Session } from '../session';

export class GitLabError extends Error {
	constructor(
		message: string,
		readonly status: number
	) {
		super(message);
	}
}

/**
 * The OAuth access token is sent as a Bearer token; the kiosk's service token goes in PRIVATE-TOKEN.
 * GitLab accepts either way, but this keeps the two easy to tell apart in logs.
 */
export type Credential = { kind: 'oauth'; token: string } | { kind: 'service'; token: string };

export function credentialFor(session: Session, cfg: ServerConfig): Credential {
	return session.kind === 'user'
		? { kind: 'oauth', token: session.accessToken }
		: { kind: 'service', token: cfg.serviceToken ?? '' };
}

/** Cache key: one entry per user; all kiosk screens share one. */
export function viewerKey(session: Session): string {
	return session.kind === 'user' ? `user:${session.user.id}` : 'kiosk';
}

const REQUEST_TIMEOUT_MS = 20_000;

export interface GqlResponse<T> {
	data: T;
	/** Partial errors (data still returned), e.g. a Premium-only part on Free. Logged, not shown. */
	errors: string[];
}

export async function graphql<T>(
	cfg: ServerConfig,
	cred: Credential,
	query: string,
	variables: Record<string, unknown> = {}
): Promise<GqlResponse<T>> {
	const headers: Record<string, string> = { 'Content-Type': 'application/json', Accept: 'application/json' };
	if (cred.kind === 'oauth') headers.Authorization = `Bearer ${cred.token}`;
	else headers['PRIVATE-TOKEN'] = cred.token;

	let res: Response;
	try {
		res = await fetch(`${cfg.gitlabUrl}/api/graphql`, {
			method: 'POST',
			headers,
			body: JSON.stringify({ query, variables }),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
	} catch (err) {
		const reason = err instanceof Error ? err.message : String(err);
		throw new GitLabError(`Could not reach GitLab (${reason})`, 0);
	}

	if (!res.ok) {
		// Don't echo GitLab's response body: the status code is enough to diagnose.
		const hint =
			res.status === 401
				? 'GitLab rejected the token.'
				: res.status === 403
					? 'You do not have access to this group in GitLab.'
					: res.status === 429
						? 'GitLab is rate limiting the board. Raise CACHE_SECONDS.'
						: 'GitLab returned an error.';
		throw new GitLabError(hint, res.status);
	}

	let body: { data?: T | null; errors?: { message?: string }[] };
	try {
		body = await res.json();
	} catch {
		throw new GitLabError('GitLab returned something that is not JSON.', 502);
	}
	const errors = (body.errors ?? []).map((e) => String(e?.message ?? 'error').slice(0, 300));
	if (!body.data) {
		// Usually a schema mismatch (a field this GitLab doesn't have). The operator needs the
		// message; it goes to the log and the UI gets a fixed text.
		console.error('[gitlab] GraphQL errors:', errors.join(' | '));
		const auth = errors.some((e) => /permission|not authorized|access/i.test(e));
		throw new GitLabError(
			auth
				? 'GitLab refused the request (permissions).'
				: 'GitLab rejected the board\'s query. Run scripts/introspect.ts and see the server log.',
			auth ? 403 : 422
		);
	}
	if (errors.length) console.warn('[gitlab] partial GraphQL errors:', errors.join(' | '));
	return { data: body.data, errors };
}

// ---- REST ----------------------------------------------------------------------------------------
// Most of the board speaks GraphQL. Label management uses REST: GitLab's GraphQL API can create a
// label but not rename, recolour or delete one, and the REST labels API does all of it for both
// groups and projects. Same token, same timeout.

function authHeaders(cred: Credential): Record<string, string> {
	return cred.kind === 'oauth' ? { Authorization: `Bearer ${cred.token}` } : { 'PRIVATE-TOKEN': cred.token };
}

export interface RestResponse<T> {
	/** Parsed JSON, or null for an empty answer (DELETE → 204) */
	data: T | null;
	/** The next page from GitLab's x-next-page header, for list endpoints */
	nextPage: number | null;
}

/**
 * GitLab's REST validation errors → one short line, e.g. { message: { title: ['has already been
 * taken'] } } → "title has already been taken". Only used for 400/409/422, where the text is the
 * useful part ("that name is taken"); other statuses get fixed texts, as in graphql().
 * The result is shown as text (never HTML), capped, without control characters.
 */
export function restErrorMessage(body: unknown): string | null {
	if (!body || typeof body !== 'object') return null;
	const b = body as { message?: unknown; error?: unknown };
	const parts: string[] = [];
	const add = (s: unknown) => {
		if (typeof s === 'string' && s.trim()) parts.push(s.trim());
	};
	if (typeof b.message === 'string') add(b.message);
	else if (b.message && typeof b.message === 'object') {
		for (const [field, msgs] of Object.entries(b.message as Record<string, unknown>)) {
			for (const m of Array.isArray(msgs) ? msgs : [msgs]) if (typeof m === 'string') add(`${field} ${m}`);
		}
	}
	add(b.error);
	if (!parts.length) return null;
	// eslint-disable-next-line no-control-regex
	return parts.join('; ').replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 200);
}

/**
 * One REST call: `path` is everything after /api/v4 (callers encode the path segments). Throws
 * GitLabError with a status the routes map to their own answers.
 */
export async function rest<T>(
	cfg: ServerConfig,
	cred: Credential,
	method: 'GET' | 'POST' | 'PUT' | 'DELETE',
	path: string,
	body?: Record<string, unknown>
): Promise<RestResponse<T>> {
	const headers: Record<string, string> = { Accept: 'application/json', ...authHeaders(cred) };
	if (body) headers['Content-Type'] = 'application/json';
	let res: Response;
	try {
		res = await fetch(`${cfg.gitlabUrl}/api/v4${path}`, {
			method,
			headers,
			body: body ? JSON.stringify(body) : undefined,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
	} catch (err) {
		throw new GitLabError(`Could not reach GitLab (${err instanceof Error ? err.message : String(err)})`, 0);
	}
	const text = await res.text().catch(() => '');
	let json: unknown = null;
	if (text) {
		try {
			json = JSON.parse(text);
		} catch {
			if (res.ok) throw new GitLabError('GitLab returned something that is not JSON.', 502);
		}
	}
	if (!res.ok) {
		const s = res.status;
		const message =
			s === 401
				? 'GitLab rejected the token.'
				: s === 403
					? "You don't have permission to do that in GitLab."
					: s === 404
						? 'Not found in GitLab, or you cannot see it.'
						: s === 429
							? 'GitLab is rate limiting the board. Wait a minute and try again.'
							: s === 400 || s === 409 || s === 422
								? `GitLab rejected the change: ${restErrorMessage(json) ?? 'invalid request'}`
								: 'GitLab returned an error.';
		throw new GitLabError(message, s);
	}
	const next = Number(res.headers.get('x-next-page'));
	return { data: (json as T | null) ?? null, nextPage: Number.isInteger(next) && next > 0 ? next : null };
}

// ---- GITLAB_GROUP as a numeric id ----------------------------------------------------------------
// GraphQL's group(fullPath:) only takes a path, but GITLAB_GROUP may be a numeric id (review M6).
// The id is resolved once via REST (which accepts ids) and remembered. Only the id → path mapping
// is shared between viewers; every query still runs with the viewer's own token, so someone who
// can't see the group still gets "not found".

const resolvedGroupPaths = new Map<string, string>();

export function isNumericGroup(group: string): boolean {
	return /^\d+$/.test(group);
}

/** The group's full path for GraphQL. A path is returned as is. */
export async function groupPath(cfg: ServerConfig, cred: Credential): Promise<string> {
	if (!isNumericGroup(cfg.group)) return cfg.group;
	const known = resolvedGroupPaths.get(cfg.group);
	if (known) return known;
	const headers: Record<string, string> = { Accept: 'application/json', ...authHeaders(cred) };
	let res: Response;
	try {
		res = await fetch(`${cfg.gitlabUrl}/api/v4/groups/${cfg.group}?with_projects=false`, {
			headers,
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS)
		});
	} catch (err) {
		throw new GitLabError(`Could not reach GitLab (${err instanceof Error ? err.message : String(err)})`, 0);
	}
	if (res.status === 401) throw new GitLabError('GitLab rejected the token.', 401);
	if (res.status === 403 || res.status === 404) throw new GitLabError('Group not found, or you cannot see it. Check GITLAB_GROUP.', 404);
	if (!res.ok) throw new GitLabError('GitLab returned an error.', res.status);
	const body = (await res.json().catch(() => null)) as { full_path?: unknown } | null;
	const path = typeof body?.full_path === 'string' ? body.full_path : '';
	if (!/^[\w.-]+(\/[\w.-]+)*$/.test(path)) throw new GitLabError('GitLab returned an unexpected group path.', 502);
	resolvedGroupPaths.set(cfg.group, path);
	return path;
}

/** For display: the resolved path once known, else the configured value. */
export function groupLabelFor(cfg: ServerConfig): string {
	return resolvedGroupPaths.get(cfg.group) ?? cfg.group;
}

/** Test hook */
export function _resetGroupPaths() {
	resolvedGroupPaths.clear();
}
