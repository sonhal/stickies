/**
 * A component loaded on first use instead of with the page, for things only shown after the user
 * does something (the item panel, dialogs, the command palette). Keeps them out of the script the
 * first paint waits for.
 *
 *   const panel = lazy(() => import('$lib/components/ItemPanel.svelte'));
 *   $effect(() => { if (open) panel.load(); });
 *   {#if open && panel.current}{@const Panel = panel.current}<Panel … />{/if}
 *
 * `current` is null until loaded. Call `load()` early (e.g. when the browser is idle) so a first open
 * is instant. A failed load (offline, or a new deploy removed the old chunk) can be tried again.
 */
export interface Lazy<T> {
	readonly current: T | null;
	load(): Promise<void>;
}

export function lazy<T>(importer: () => Promise<{ default: T }>): Lazy<T> {
	let current = $state.raw<T | null>(null);
	let loading: Promise<void> | null = null;
	return {
		get current() {
			return current;
		},
		load() {
			loading ??= importer().then(
				(m) => {
					current = m.default;
				},
				(err) => {
					loading = null;
					console.warn('[lazy] could not load a component:', err);
				}
			);
			return loading;
		}
	};
}

/** Run `fn` once the browser is idle (or after a short delay where requestIdleCallback is missing). */
export function whenIdle(fn: () => void): () => void {
	if (typeof requestIdleCallback === 'function') {
		const id = requestIdleCallback(fn, { timeout: 3000 });
		return () => cancelIdleCallback(id);
	}
	const t = setTimeout(fn, 200);
	return () => clearTimeout(t);
}
