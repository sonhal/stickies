<script lang="ts">
	/**
	 * The person's GitLab profile picture when GitLab gave one (`src`), else initials. Initials also
	 * stay underneath while the picture loads, and come back if it fails (e.g. the CSP blocks its host,
	 * see `avatarOrigins` in server/config.ts). Color from the id, stable.
	 */
	let { name, id, size = 20, src = null }: { name: string; id: string; size?: number; src?: string | null } = $props();
	const initials = $derived(
		name
			.split(/\s+/)
			.filter(Boolean)
			.slice(0, 2)
			.map((p) => p[0]?.toUpperCase() ?? '')
			.join('') || '?'
	);
	const slot = $derived(([...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 8) + 1);
	/** The src that failed to load: a different src (the person changed it) is tried again. */
	let failed = $state<string | null>(null);
	const showImg = $derived(!!src && failed !== src);

	/**
	 * The error listener is added here, not as `onerror`: server-rendered, that becomes an inline
	 * handler attribute, which the CSP (script-src without 'unsafe-inline') blocks. An image that
	 * already failed before the page hydrated is caught by the `complete` check.
	 */
	function fallback(img: HTMLImageElement) {
		const fail = () => (failed = img.getAttribute('src'));
		if (img.complete && img.naturalWidth === 0) fail();
		img.addEventListener('error', fail);
		return () => img.removeEventListener('error', fail);
	}
</script>

<span
	class="avatar"
	title={name}
	style="--a: var(--series-{slot}); --a-ink: var(--series-{slot}-ink); width: {size}px; height: {size}px; font-size: {Math.round(size * 0.45)}px"
	>{initials}{#if showImg}<img
			{src}
			alt=""
			width={size}
			height={size}
			loading="lazy"
			decoding="async"
			referrerpolicy="no-referrer"
			draggable="false"
			{@attach fallback}
		/>{/if}</span
>

<style>
	.avatar {
		position: relative;
		display: inline-grid;
		place-items: center;
		border-radius: 50%;
		background: var(--a);
		color: var(--a-ink);
		font-weight: 650;
		letter-spacing: 0.02em;
		flex: none;
		line-height: 1;
		overflow: hidden;
	}
	img {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		object-fit: cover;
		border-radius: 50%;
		/* Transparent PNGs still look like a round avatar */
		background: var(--a);
	}
</style>
