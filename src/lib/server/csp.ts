/**
 * The CSP itself is in svelte.config.js, fixed at build time. GitLab's address is only known at run
 * time (GITLAB_URL), so the hook adds the avatar origins to img-src on each response here.
 */

/** Only scheme://host[:port], so nothing can break out of the directive (no spaces, `;` or quotes). */
const ORIGIN = /^https?:\/\/[a-z0-9.-]+(?::\d{1,5})?$|^https?:\/\/\[[0-9a-f:]+\](?::\d{1,5})?$/i;

/** Adds `origins` to the policy's img-src directive. A policy without img-src is returned as it is. */
export function withImgSources(policy: string, origins: string[]): string {
	const extra = [...new Set(origins.filter((o) => ORIGIN.test(o)))];
	if (!extra.length) return policy;
	return policy
		.split(';')
		.map((d) => {
			const parts = d.trim().split(/\s+/);
			if (parts[0]?.toLowerCase() !== 'img-src') return d;
			const have = new Set(parts.slice(1));
			return ` ${[...parts, ...extra.filter((o) => !have.has(o))].join(' ')}`;
		})
		.join(';')
		.trim();
}
