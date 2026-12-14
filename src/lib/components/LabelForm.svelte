<script lang="ts">
	/**
	 * Name, colour and description of one label, for "New label" and "Edit" on the /labels page.
	 * Checks the name and colour like the server does, so most mistakes show before a round trip.
	 * Enter saves, Esc cancels.
	 */
	import { LABEL_COLOR, LABEL_DESCRIPTION_MAX, LABEL_NAME_MAX, LABEL_PRESETS, checkLabelName, textColorOn } from '$lib/labels';

	interface Values {
		name: string;
		color: string;
		description: string;
	}
	interface Props {
		initial: Values;
		saveLabel: string;
		busy?: boolean;
		onsave: (v: Values) => void;
		oncancel: () => void;
	}
	let { initial, saveLabel, busy = false, onsave, oncancel }: Props = $props();

	// svelte-ignore state_referenced_locally
	let name = $state(initial.name);
	// svelte-ignore state_referenced_locally
	let color = $state(initial.color);
	// svelte-ignore state_referenced_locally
	let description = $state(initial.description);
	let tried = $state(false);
	const uid = Math.random().toString(36).slice(2, 8);

	const nameCheck = $derived(checkLabelName(name));
	const colorOk = $derived(LABEL_COLOR.test(color.trim()));
	const changed = $derived(name.trim() !== initial.name || color.trim().toLowerCase() !== initial.color.toLowerCase() || description.trim() !== initial.description);
	const error = $derived(!nameCheck.ok ? nameCheck.error : !colorOk ? 'Use a colour like #6699cc' : null);
	const preview = $derived(colorOk ? color.trim() : '#808080');

	function save() {
		tried = true;
		if (error || busy || !changed) return;
		onsave({ name: name.trim(), color: color.trim().toLowerCase(), description: description.trim() });
	}

	function onkey(e: KeyboardEvent) {
		if (e.key === 'Escape') {
			e.preventDefault();
			e.stopPropagation();
			if (!busy) oncancel();
		} else if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
			e.preventDefault();
			save();
		}
	}
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<form
	class="form"
	onsubmit={(e) => {
		e.preventDefault();
		save();
	}}
	onkeydown={onkey}
	aria-busy={busy}
>
	<div class="row">
		<span class="chip" style="background: {preview}; color: {textColorOn(preview)}">{name.trim() || 'Label'}</span>
	</div>
	<div class="row fields">
		<label class="grow">
			<span class="lbl">Name</span>
			<!-- svelte-ignore a11y_autofocus -->
			<input class="input" type="text" bind:value={name} maxlength={LABEL_NAME_MAX} autofocus placeholder="e.g. bug, or area::backend" aria-invalid={tried && !nameCheck.ok} />
		</label>
		<label class="grow">
			<span class="lbl">Description <span class="muted">(optional)</span></span>
			<input class="input" type="text" bind:value={description} maxlength={LABEL_DESCRIPTION_MAX} placeholder="What the label is for" />
		</label>
	</div>
	<div class="row colors">
		<span class="lbl" id="color-{uid}">Colour</span>
		<div class="swatches" role="radiogroup" aria-labelledby="color-{uid}">
			{#each LABEL_PRESETS as c (c)}
				<button
					type="button"
					class="swatch"
					class:on={color.toLowerCase() === c}
					style="background: {c}"
					role="radio"
					aria-checked={color.toLowerCase() === c}
					aria-label={c}
					title={c}
					onclick={() => (color = c)}
				></button>
			{/each}
		</div>
		<input class="picker" type="color" value={colorOk && color.trim().length === 7 ? color.trim() : '#808080'} oninput={(e) => (color = e.currentTarget.value)} aria-label="Pick any colour" />
		<input class="input hex" type="text" bind:value={color} maxlength={7} spellcheck="false" aria-label="Colour as hex" aria-invalid={tried && !colorOk} />
	</div>
	<div class="row actions">
		{#if tried && error}<span class="err" role="alert">{error}</span>{/if}
		<button type="button" class="btn ghost small" onclick={oncancel} disabled={busy}>Cancel</button>
		<button type="submit" class="btn primary small" disabled={busy || !changed}>{busy ? 'Saving…' : saveLabel}</button>
	</div>
</form>

<style>
	.form {
		display: flex;
		flex-direction: column;
		gap: 10px;
		padding: 12px;
		border: 1px solid var(--border);
		border-radius: var(--radius);
		background: var(--surface-2);
	}
	.row {
		display: flex;
		align-items: center;
		gap: 10px;
		flex-wrap: wrap;
	}
	.fields label {
		display: flex;
		flex-direction: column;
		gap: 4px;
		min-width: 200px;
	}
	.grow {
		flex: 1;
	}
	.lbl {
		font-size: 12px;
		font-weight: 600;
		color: var(--text-secondary);
	}
	.chip {
		display: inline-block;
		max-width: 100%;
		padding: 1px 9px;
		border-radius: 999px;
		font-size: 12.5px;
		font-weight: 600;
		line-height: 20px;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.swatches {
		display: flex;
		flex-wrap: wrap;
		gap: 4px;
	}
	.swatch {
		width: 20px;
		height: 20px;
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 5px;
		cursor: pointer;
	}
	.swatch.on {
		outline: 2px solid var(--accent);
		outline-offset: 1px;
	}
	.picker {
		width: 30px;
		height: 26px;
		padding: 0;
		border: 1px solid var(--border);
		border-radius: 6px;
		background: transparent;
		cursor: pointer;
	}
	.hex {
		width: 90px;
		font-family: var(--mono);
	}
	.actions {
		justify-content: flex-end;
	}
	.err {
		margin-right: auto;
		color: var(--danger);
		font-size: 13px;
	}
</style>
