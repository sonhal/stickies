import { env } from '$env/dynamic/private';
import { deriveKey } from './session';

export class ConfigError extends Error {}

export interface ServerConfig {
	gitlabUrl: string;
	/**
	 * Origins the browser may load profile pictures from (added to the CSP's img-src): GitLab itself,
	 * for uploaded avatars, and Gravatar, which GitLab's avatarUrl points to for everyone else.
	 */
	avatarOrigins: string[];
	group: string;
	labelFilter: string | undefined;
	cacheMs: number;
	oauth: { clientId: string; clientSecret: string } | null;
	/** Service token, only used for kiosk sessions */
	serviceToken: string | null;
	kioskKey: string | null;
	/** KIOSK_EDIT: the kiosk can edit issues. GITLAB_TOKEN must then have the api scope (else only read_api). */
	kioskEdit: boolean;
	sessionKey: Buffer;
	flowKey: Buffer;
	/** Max time a user stays signed in before they must log in again, ms. Short: the token has `api` scope. */
	sessionMaxAgeMs: number;
	/** Schema (custom fields, statuses, projects…) cache per viewer, ms */
	schemaCacheMs: number;
	/** Closed items older than this are not fetched (the "completed issues" window cap) */
	closedDaysMax: number;
	/** Most open (and, separately, recently closed) items fetched per group or project. Past it, the board says so. */
	itemsMax: number;
	/** 'group': one group workItems query. 'projects': one query per project (fallback, see README). */
	itemsMode: 'group' | 'projects';
	/** Config view ids a kiosk shows, in order */
	kioskViews: string[];
	/** Kiosk: switch to the next view every N seconds. 0 = stay on the first. */
	kioskRotateSeconds: number;
	/** Writes per session per minute */
	writeRatePerMinute: number;
	/**
	 * WRAPPED_GROUPS: more groups (paths or numeric ids) whose work counts in /wrapped, the year in
	 * review, besides GITLAB_GROUP. For teams whose year is spread over groups they no longer use.
	 * The board itself only ever shows GITLAB_GROUP.
	 */
	wrappedGroups: string[];
}

/** Where GitLab's avatarUrl points for users without an uploaded picture (https and http setups). */
const GRAVATAR_ORIGINS = ['https://secure.gravatar.com', 'https://www.gravatar.com'];

let cached: ServerConfig | null = null;

/** Reads and validates env once. Throws ConfigError with a message meant for the operator. */
export function serverConfig(): ServerConfig {
	if (cached) return cached;

	const gitlabUrl = (env.GITLAB_URL?.trim() || 'https://gitlab.com').replace(/\/+$/, '');
	let parsed: URL;
	try {
		parsed = new URL(gitlabUrl);
	} catch {
		throw new ConfigError(`GITLAB_URL is not a valid URL: ${gitlabUrl}`);
	}
	const isLocal = ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
	if (parsed.protocol !== 'https:' && !isLocal) {
		throw new ConfigError('GITLAB_URL must use https:// so tokens are not sent in clear text.');
	}

	const group = env.GITLAB_GROUP?.trim();
	if (!group) throw new ConfigError('GITLAB_GROUP must be set.');

	const clientId = env.GITLAB_OAUTH_CLIENT_ID?.trim();
	const clientSecret = env.GITLAB_OAUTH_CLIENT_SECRET?.trim();
	if (!!clientId !== !!clientSecret) {
		throw new ConfigError('Set both GITLAB_OAUTH_CLIENT_ID and GITLAB_OAUTH_CLIENT_SECRET, or neither.');
	}
	const oauth = clientId && clientSecret ? { clientId, clientSecret } : null;

	const serviceToken = env.GITLAB_TOKEN?.trim() || null;
	const kioskKey = env.KIOSK_KEY?.trim() || null;
	if (kioskKey && kioskKey.length < 24) {
		throw new ConfigError('KIOSK_KEY must be at least 24 characters (try: openssl rand -base64 32).');
	}
	if (kioskKey && !serviceToken) {
		throw new ConfigError('KIOSK_KEY is set but GITLAB_TOKEN is not. Kiosk screens need the service token.');
	}
	if (!oauth && !kioskKey) {
		throw new ConfigError(
			'No way to sign in is configured. Set GITLAB_OAUTH_CLIENT_ID/SECRET for user login, and/or KIOSK_KEY + GITLAB_TOKEN for a kiosk screen.'
		);
	}

	const wrappedGroups = [
		...new Set(
			(env.WRAPPED_GROUPS ?? '')
				.split(',')
				.map((g) => g.trim().replace(/^\/+|\/+$/g, ''))
				.filter((g) => g && g !== group)
		)
	];
	const badGroup = wrappedGroups.find((g) => !/^(\d+|[\w.-]+(\/[\w.-]+)*)$/.test(g));
	if (badGroup) throw new ConfigError(`WRAPPED_GROUPS: "${badGroup}" is not a group path or id.`);

	const secret = env.SESSION_SECRET ?? '';
	if (secret.length < 32) {
		throw new ConfigError('SESSION_SECRET must be at least 32 characters (try: openssl rand -base64 48).');
	}

	const num = (raw: string | undefined, dflt: number, min = 0) => {
		const n = Number(raw ?? dflt);
		return Number.isFinite(n) && n >= min ? n : dflt;
	};
	const itemsMode = (env.GITLAB_ITEMS_MODE?.trim() || 'group').toLowerCase();
	if (itemsMode !== 'group' && itemsMode !== 'projects') {
		throw new ConfigError('GITLAB_ITEMS_MODE must be "group" or "projects".');
	}
	const kioskViews = (env.KIOSK_VIEWS ?? 'priority-effort')
		.split(',')
		.map((v) => v.trim())
		// "standup" was the Eisenhower tool, now removed: a kiosk still configured for it gets its successor
		.map((v) => (v === 'standup' ? 'priority-effort' : v))
		.filter(Boolean);

	cached = {
		gitlabUrl,
		avatarOrigins: [parsed.origin, ...GRAVATAR_ORIGINS],
		group,
		labelFilter: env.GITLAB_LABEL_FILTER?.trim() || undefined,
		cacheMs: num(env.CACHE_SECONDS, 30) * 1000,
		oauth,
		serviceToken,
		kioskKey,
		kioskEdit: /^(1|true|yes)$/i.test(env.KIOSK_EDIT?.trim() ?? ''),
		sessionKey: deriveKey(secret, 'session-cookie-v1'),
		flowKey: deriveKey(secret, 'oauth-flow-cookie-v1'),
		// Every user session holds an `api`-scope token, so sessions are short by default (any length > 0).
		sessionMaxAgeMs: num(env.SESSION_MAX_AGE_DAYS, 1, Number.MIN_VALUE) * 86_400_000,
		schemaCacheMs: num(env.SCHEMA_CACHE_SECONDS, 600) * 1000,
		closedDaysMax: Math.min(365, num(env.CLOSED_DAYS_MAX, 30)),
		itemsMax: Math.min(20_000, Math.floor(num(env.ITEMS_MAX, 5000, 1))),
		itemsMode: itemsMode as 'group' | 'projects',
		kioskViews: kioskViews.length ? kioskViews : ['priority-effort'],
		kioskRotateSeconds: num(env.KIOSK_ROTATE_SECONDS, 0),
		writeRatePerMinute: num(env.WRITE_RATE_PER_MINUTE, 60, 1),
		wrappedGroups
	};
	return cached;
}
