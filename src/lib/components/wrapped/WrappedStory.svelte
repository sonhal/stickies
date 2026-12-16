<script lang="ts">
	/**
	 * The year in review as a story: full-screen slides that advance by themselves, with a progress
	 * bar per slide. Tap the right side (or →) for the next slide, the left side (or ←) to go back,
	 * hold (or Space) to pause, Esc to leave. Slides without data for this team are left out.
	 */
	import { goto } from '$app/navigation';
	import type { Snippet } from 'svelte';
	import Avatar from '$lib/components/ui/Avatar.svelte';
	import CountUp from './CountUp.svelte';
	import { emojiFor } from '$lib/wrapped/emoji';
	import {
		duration,
		fmt,
		hourLabel,
		MONTH_NAMES,
		MONTHS,
		summaryText,
		WEEKDAYS,
		type YearStats
	} from '$lib/wrapped/stats';
	import type { WrappedData, WrappedItem } from '$lib/wrapped/types';

	let { data, stats }: { data: WrappedData; stats: YearStats } = $props();

	interface Slide {
		key: string;
		/** background, text, accent */
		theme: [string, string, string];
		body: Snippet;
		/** Seconds on screen before moving on */
		seconds?: number;
	}

	const s = $derived(stats);
	const dayFmt = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long' });
	const monthYear = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric' });
	const plural = (n: number, one: string, many = `${one}s`) => `${fmt(n)} ${n === 1 ? one : many}`;
	const max = (list: number[]) => Math.max(1, ...list);
	const lineupSize = (i: number) => (i === 0 ? 11 : i < 3 ? 7.5 : i < 7 ? 5.5 : 4.2);

	const slides: Slide[] = $derived.by(() => {
		const list: Slide[] = [{ key: 'intro', theme: ['#2b1055', '#fff', '#ff5fa2'], body: intro, seconds: 6 }];
		if (s.closed + s.canceled === 0) {
			list.push({ key: 'quiet', theme: ['#101820', '#f2f2f2', '#7ee8fa'], body: quiet });
			list.push({ key: 'outro', theme: ['#141414', '#fff', '#ff5fa2'], body: outro });
			return list;
		}
		list.push({ key: 'closed', theme: ['#ff5a36', '#1b0700', '#fff3b0'], body: closed });
		list.push({ key: 'months', theme: ['#0e0e10', '#f4f4f4', '#c6f432'], body: months });
		list.push({ key: 'rhythm', theme: ['#1e3cff', '#fff', '#ffd23f'], body: rhythm });
		if (s.streak || s.busiestDay) list.push({ key: 'streak', theme: ['#ffd23f', '#231a00', '#ff3d7f'], body: streak });
		if (s.medianDays !== null) list.push({ key: 'speed', theme: ['#3a0ca3', '#fff', '#4cc9f0'], body: speed, seconds: 9 });
		if (s.topLabels.length) list.push({ key: 'labels', theme: ['#ff8fab', '#2a0012', '#2a0012'], body: labels });
		if (s.topProjects.length || s.epicOfYear) list.push({ key: 'projects', theme: ['#06d6a0', '#00261c', '#073b4c'], body: projects, seconds: 9 });
		if (s.mergeRequests) list.push({ key: 'mrs', theme: ['#111111', '#f5f5f5', '#9b7bff'], body: mrs, seconds: 9 });
		if (s.reactions?.total || s.mostDiscussed) list.push({ key: 'buzz', theme: ['#ffbe0b', '#1f1600', '#d00000'], body: buzz, seconds: 9 });
		if (s.lineup.length) list.push({ key: 'lineup', theme: ['#f72585', '#fff', '#fff35c'], body: lineup, seconds: 10 });
		if (s.awards.length) list.push({ key: 'awards', theme: ['#0b132b', '#fff', '#5bc0be'], body: awards, seconds: 12 });
		if (s.oldestOpen) list.push({ key: 'repeat', theme: ['#2d6a4f', '#f1faee', '#ffd6a5'], body: repeat });
		list.push({ key: 'personality', theme: [s.personality.colors[0], '#fff', s.personality.colors[1]], body: personality, seconds: 10 });
		list.push({ key: 'outro', theme: ['#141414', '#fff', '#ff5fa2'], body: outro });
		return list;
	});

	// ---- Playback --------------------------------------------------------------------------------

	let index = $state(0);
	let progress = $state(0);
	let paused = $state(false);
	let holding = $state(false);
	let copied = $state(false);
	const slide = $derived(slides[Math.min(index, slides.length - 1)]);
	const last = $derived(index >= slides.length - 1);

	function go(to: number) {
		index = Math.max(0, Math.min(slides.length - 1, to));
		progress = 0;
	}
	const next = () => (last ? (progress = 1) : go(index + 1));
	const prev = () => (progress > 0.15 || index === 0 ? (progress = 0) : go(index - 1));

	$effect(() => {
		const seconds = slide.seconds ?? 8;
		let raf = 0;
		let before = performance.now();
		const tick = (t: number) => {
			const dt = t - before;
			before = t;
			if (!paused && !holding && !document.hidden && progress < 1) {
				progress = Math.min(1, progress + dt / (seconds * 1000));
				if (progress >= 1 && !last) go(index + 1);
			}
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	});

	function onKey(e: KeyboardEvent) {
		if (e.metaKey || e.ctrlKey || e.altKey) return;
		if (e.key === 'ArrowRight') next();
		else if (e.key === 'ArrowLeft') prev();
		else if (e.key === ' ' && !(e.target instanceof HTMLButtonElement)) paused = !paused;
		else if (e.key === 'Escape') goto('/');
		else return;
		e.preventDefault();
	}

	// A tap moves on (left third: back); holding pauses, like stories everywhere
	let downAt = 0;
	let holdTimer: ReturnType<typeof setTimeout> | undefined;
	function down(e: PointerEvent) {
		if ((e.target as HTMLElement).closest('a, button')) return;
		downAt = performance.now();
		holdTimer = setTimeout(() => (holding = true), 220);
	}
	function up(e: PointerEvent) {
		if ((e.target as HTMLElement).closest('a, button') || !downAt) return;
		clearTimeout(holdTimer);
		const wasHold = holding || performance.now() - downAt > 220;
		holding = false;
		downAt = 0;
		if (wasHold) return;
		const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
		if (e.clientX - box.left < box.width / 3) prev();
		else next();
	}
	function cancel() {
		clearTimeout(holdTimer);
		holding = false;
		downAt = 0;
	}

	async function copy() {
		try {
			await navigator.clipboard.writeText(`${summaryText(s, data.groupLabel)}\n`);
			copied = true;
			setTimeout(() => (copied = false), 2000);
		} catch {
			copied = false;
		}
	}

	const nameOf = (id: string | null) => data.people.find((p) => p.id === id)?.name ?? '';
	const share = (n: number) => `${Math.round(n * 100)}%`;
</script>

<svelte:window onkeydown={onKey} />

{#snippet title(item: WrappedItem)}
	{#if item.url}<a href={item.url} target="_blank" rel="noopener noreferrer">{item.title}</a>{:else}{item.title}{/if}
{/snippet}

{#snippet intro()}
	<div class="blob b1"></div>
	<div class="blob b2"></div>
	<div class="center">
		<p class="kicker rise">{data.groupLabel}{data.groups.length > 1 ? ` + ${data.groups.length - 1} more group${data.groups.length > 2 ? 's' : ''}` : ''}</p>
		<h1 class="mega rise d1">Wrapped</h1>
		<p class="year rise d2">{data.year}</p>
		<p class="lead rise d3">A year of issues, merges and late-night fixes. Let’s rewind.</p>
		<p class="hint rise d4">Tap or press → to continue</p>
	</div>
{/snippet}

{#snippet quiet()}
	<div class="center">
		<p class="kicker rise">{data.year}</p>
		<h2 class="big rise d1">A quiet year.</h2>
		<p class="lead rise d2">Nothing was closed in {data.year} that this board can see. Sometimes the best work is the planning. Come back next year.</p>
	</div>
{/snippet}

{#snippet closed()}
	<div class="stack">
		<p class="kicker rise">This year, the team closed</p>
		<p class="huge rise d1"><CountUp value={s.closed} /></p>
		<p class="big rise d2">{s.closed === 1 ? 'issue' : 'issues'}.</p>
		<div class="chips rise d3">
			<span class="chip">📬 {fmt(s.opened)} opened</span>
			{#if s.canceled}<span class="chip">✂️ {fmt(s.canceled)} canceled</span>{/if}
			{#if s.epicsLanded.length}<span class="chip">🛬 {plural(s.epicsLanded.length, 'epic')} landed</span>{/if}
		</div>
		<p class="lead rise d4">
			{#if s.net > 0}
				You finished <b>{fmt(s.net)} more</b> than you started. The backlog is smaller than it was in January.
			{:else if s.net < 0}
				The backlog grew by <b>{fmt(-s.net)}</b>. Call it ambition.
			{:else}
				Exactly as many in as out. Perfectly balanced, as all things should be.
			{/if}
		</p>
	</div>
{/snippet}

{#snippet months()}
	<div class="stack">
		<p class="kicker rise">Month by month</p>
		{#if s.busiestMonth !== null}
			<h2 class="big rise d1"><span class="accent">{MONTH_NAMES[s.busiestMonth]}</span> was your biggest month.</h2>
			<p class="lead rise d2">{plural(s.byMonth[s.busiestMonth], 'issue')} closed. Whatever happened then, do it again.</p>
		{/if}
		<div class="bars rise d3" role="img" aria-label="Issues closed per month">
			{#each s.byMonth as n, m (m)}
				<div class="bar-col">
					<div class="bar" class:top={m === s.busiestMonth} style="--h: {(n / max(s.byMonth)) * 100}%; --i: {m}"></div>
					<span class="bar-label">{MONTHS[m][0]}</span>
				</div>
			{/each}
		</div>
	</div>
{/snippet}

{#snippet rhythm()}
	<div class="stack">
		<p class="kicker rise">The rhythm</p>
		{#if s.topWeekday !== null}
			<h2 class="big rise d1"><span class="accent">{WEEKDAYS[s.topWeekday]}</span> is ship day.</h2>
		{/if}
		<div class="hbars rise d2">
			{#each s.byWeekday as n, d (d)}
				<div class="hbar-row">
					<span class="hbar-label">{WEEKDAYS[d].slice(0, 3)}</span>
					<div class="hbar" class:top={d === s.topWeekday} style="--w: {(n / max(s.byWeekday)) * 100}%; --i: {d}"></div>
					<span class="hbar-n">{n}</span>
				</div>
			{/each}
		</div>
		<div class="facts rise d3">
			{#if s.peakHour !== null}<p>⏰ Peak hour: <b>{hourLabel(s.peakHour)}</b></p>{/if}
			{#if s.lateNight}<p>🌙 <b>{plural(s.lateNight, 'issue')}</b> closed between 22:00 and 05:00</p>{/if}
			{#if s.fridayAfternoon}<p>🍻 <b>{fmt(s.fridayAfternoon)}</b> closed on Friday afternoon. Brave.</p>{/if}
			{#if s.weekend}<p>🛋️ <b>{fmt(s.weekend)}</b> on weekends. We saw that.</p>{/if}
		</div>
	</div>
{/snippet}

{#snippet streak()}
	<div class="stack">
		{#if s.streak}
			<p class="kicker rise">Longest streak</p>
			<p class="huge rise d1"><CountUp value={s.streak.days} /></p>
			<p class="big rise d2">working days in a row with something closed.</p>
			<p class="lead rise d3">{dayFmt.format(s.streak.start)} – {dayFmt.format(s.streak.end)}. Weekends don’t count, and don’t break it.</p>
		{/if}
		{#if s.busiestDay}
			<div class="card rise d4">
				<p class="card-k">Busiest day</p>
				<p class="card-v">{dayFmt.format(s.busiestDay.date)}</p>
				<p>{plural(s.busiestDay.count, 'issue')} closed in one day. Release day?</p>
			</div>
		{/if}
	</div>
{/snippet}

{#snippet speed()}
	<div class="stack">
		<p class="kicker rise">From open to done</p>
		<p class="huge rise d1">{duration((s.medianDays ?? 0) * 86_400_000).split(' ')[0]}</p>
		<p class="big rise d2">{duration((s.medianDays ?? 0) * 86_400_000).split(' ').slice(1).join(' ')}, for a typical issue.</p>
		{#if s.fastest}
			<div class="card rise d3">
				<p class="card-k">⚡ Speedrun</p>
				<p class="card-t">{@render title(s.fastest.item)}</p>
				<p>Closed {duration(s.fastest.ms)} after it was opened.</p>
			</div>
		{/if}
		{#if s.longest && s.longest.item !== s.fastest?.item}
			<div class="card rise d4">
				<p class="card-k">🐢 The long haul</p>
				<p class="card-t">{@render title(s.longest.item)}</p>
				<p>Finally done after {duration(s.longest.ms)}.</p>
			</div>
		{/if}
		{#if s.hoursLogged}<p class="lead rise d5">⏱️ {plural(Math.round(s.hoursLogged), 'hour')} logged with time tracking.</p>{/if}
	</div>
{/snippet}

{#snippet labels()}
	<div class="stack">
		<p class="kicker rise">Your top genres</p>
		<h2 class="big rise d1">The labels you couldn’t stop closing.</h2>
		<ol class="ranked">
			{#each s.topLabels as l, i (l.item.id)}
				<li class="rise" style="--d: {0.35 + i * 0.12}s">
					<span class="rank">{i + 1}</span>
					<span class="dot" style="background: {l.item.color ?? 'currentColor'}"></span>
					<span class="name">{l.item.label}</span>
					<span class="n">{fmt(l.count)}</span>
				</li>
			{/each}
		</ol>
	</div>
{/snippet}

{#snippet projects()}
	<div class="stack">
		{#if s.topProjects.length}
			<p class="kicker rise">Top projects</p>
			<ol class="ranked compact">
				{#each s.topProjects.slice(0, 3) as p, i (p.item.id)}
					<li class="rise" style="--d: {0.2 + i * 0.12}s">
						<span class="rank">{i + 1}</span><span class="name">{p.item.name}</span><span class="n">{fmt(p.count)}</span>
					</li>
				{/each}
			</ol>
		{/if}
		{#if s.epicOfYear}
			<div class="card rise d4">
				<p class="card-k">🏆 Epic of the year</p>
				<p class="card-v">{s.epicOfYear.item.title}</p>
				<p>{plural(s.epicOfYear.count, 'issue')} closed under it{s.epicOfYear.landed ? ', and it landed.' : '. Still going.'}</p>
			</div>
		{/if}
		{#if s.epicsLanded.length}
			<p class="lead rise d5">
				🛬 {s.epicsLanded.length === 1 ? 'One epic' : `${s.epicsLanded.length} epics`} landed:
				{s.epicsLanded.slice(0, 4).map((e) => e.title).join(', ')}{s.epicsLanded.length > 4 ? ' …' : '.'}
			</p>
		{/if}
	</div>
{/snippet}

{#snippet mrs()}
	{@const m = s.mergeRequests!}
	<div class="stack">
		<p class="kicker rise">Shipped</p>
		<p class="huge rise d1"><CountUp value={m.count} /></p>
		<p class="big rise d2">merge requests merged.</p>
		{#if m.additions !== null}
			<div class="diff rise d3">
				<span class="add">+<CountUp value={m.additions} ms={1800} /></span>
				<span class="del">−<CountUp value={m.deletions ?? 0} ms={1800} /></span>
			</div>
		{/if}
		<div class="facts rise d4">
			{#if m.avgHoursToMerge !== null}
				<p>⏳ Average time to merge: <b>{duration(m.avgHoursToMerge * 3_600_000)}</b></p>
			{/if}
			{#if s.closedByMr !== null && s.closedByMr > 0}
				<p>🔗 <b>{share(s.closedByMr)}</b> of closed issues had a merge request closing them</p>
			{/if}
		</div>
		<div class="spark rise d5" aria-hidden="true">
			{#each m.byMonth as n, i (i)}<span style="--h: {(n / max(m.byMonth)) * 100}%; --i: {i}"></span>{/each}
		</div>
	</div>
{/snippet}

{#snippet buzz()}
	<div class="stack">
		{#if s.reactions?.topEmoji.length}
			<p class="kicker rise">Your emoji of the year</p>
			<p class="emoji-hero rise d1">{emojiFor(s.reactions.topEmoji[0].item)}</p>
			<p class="lead rise d2">
				Used {plural(s.reactions.topEmoji[0].count, 'time')}, out of {plural(s.reactions.total, 'reaction')} this year.
				{#if s.reactions.topEmoji.length > 1}Runners-up: {s.reactions.topEmoji.slice(1).map((e) => emojiFor(e.item)).join(' ')}{/if}
			</p>
		{/if}
		{#if s.reactions?.mostLoved}
			<div class="card rise d3">
				<p class="card-k">❤️ Most loved</p>
				<p class="card-t">{@render title(s.reactions.mostLoved.item)}</p>
				<p>{plural(s.reactions.mostLoved.upvotes, 'thumbs up', 'thumbs up')}</p>
			</div>
		{/if}
		{#if s.mostDiscussed}
			<div class="card rise d4">
				<p class="card-k">💬 Most discussed</p>
				<p class="card-t">{@render title(s.mostDiscussed.item)}</p>
				<p>{plural(s.mostDiscussed.count, 'thread')}{s.mostDiscussed.item.outcome === 'canceled' ? ', and then it was canceled' : ''}.</p>
			</div>
		{/if}
	</div>
{/snippet}

{#snippet lineup()}
	<div class="poster">
		<p class="kicker rise">{data.groupLabel} presents</p>
		<h2 class="fest rise d1">FEST {data.year}</h2>
		<p class="lineup">
			{#each s.lineup.slice(0, 18) as p, i (p.item.id)}
				<span class="act rise" style="--d: {0.4 + i * 0.07}s; font-size: {lineupSize(i)}cqw">{p.item.name}</span>{#if i < Math.min(s.lineup.length, 18) - 1}<span class="sep">✦</span>{/if}
			{/each}
		</p>
		<p class="lead rise d5">Everyone who closed an issue this year. Headliners by issues closed.</p>
	</div>
{/snippet}

{#snippet awards()}
	<div class="stack">
		<p class="kicker rise">The team awards</p>
		<div class="awards">
			{#each s.awards.slice(0, 6) as a, i (a.key)}
				<div class="award rise" style="--d: {0.25 + i * 0.25}s">
					<div class="faces">
						<Avatar name={a.person.name} id={a.person.id} src={a.person.avatarUrl} size={40} />
						{#if a.partner}<Avatar name={a.partner.name} id={a.partner.id} src={a.partner.avatarUrl} size={40} />{/if}
					</div>
					<p class="award-t">{a.title}</p>
					<p class="award-p">{a.person.name}{a.partner ? ` & ${a.partner.name}` : ''}</p>
					<p class="award-v">{a.value}</p>
					<p class="award-b">{a.blurb}</p>
				</div>
			{/each}
		</div>
	</div>
{/snippet}

{#snippet repeat()}
	{@const o = s.oldestOpen!}
	<div class="stack">
		<p class="kicker rise">Still on repeat</p>
		<h2 class="big rise d1">Some songs never leave the playlist.</h2>
		<div class="card rise d2">
			<p class="card-t">{@render title(o)}</p>
			<p>Open since <b>{monthYear.format(new Date(o.created))}</b>. That’s {duration(Date.now() - Date.parse(o.created))}.</p>
			{#if o.author}<p class="soft">Opened by {nameOf(o.author)}.</p>{/if}
		</div>
		<p class="lead rise d3">Next year. Definitely next year.</p>
	</div>
{/snippet}

{#snippet personality()}
	<div class="blob b1"></div>
	<div class="center">
		<p class="kicker rise">Your team’s personality</p>
		<h2 class="mega small rise d1">{s.personality.name}</h2>
		<p class="lead rise d2">{s.personality.blurb}</p>
		<div class="chips rise d3">
			{#each s.personality.traits as t (t)}<span class="chip">{t}</span>{/each}
		</div>
	</div>
{/snippet}

{#snippet outro()}
	<div class="stack">
		<div class="summary rise">
			<p class="summary-h">{data.groupLabel} · Wrapped {data.year}</p>
			<div class="grid">
				<div><p class="k">Closed</p><p class="v">{fmt(s.closed)}</p></div>
				<div><p class="k">Opened</p><p class="v">{fmt(s.opened)}</p></div>
				{#if s.mergeRequests}<div><p class="k">Merged</p><p class="v">{fmt(s.mergeRequests.count)}</p></div>{/if}
				{#if s.busiestMonth !== null}<div><p class="k">Top month</p><p class="v">{MONTH_NAMES[s.busiestMonth]}</p></div>{/if}
				{#if s.topLabels[0]}<div><p class="k">Top label</p><p class="v">{s.topLabels[0].item.label}</p></div>{/if}
				{#if s.streak}<div><p class="k">Streak</p><p class="v">{s.streak.days} days</p></div>{/if}
			</div>
			<p class="k">Personality</p>
			<p class="v persona">{s.personality.name}</p>
			{#if s.lineup.length}
				<p class="k">Headliners</p>
				<p class="heads">{s.lineup.slice(0, 3).map((p) => p.item.name).join(' · ')}</p>
			{/if}
		</div>
		<div class="actions rise d2">
			<button type="button" onclick={copy}>{copied ? 'Copied ✓' : 'Copy summary'}</button>
			<button type="button" onclick={() => go(0)}>Replay</button>
			<a href="/">Back to the board</a>
		</div>
		{#if data.warnings.length}
			<p class="soft small-print rise d3">{data.warnings.join(' ')}</p>
		{/if}
	</div>
{/snippet}

<div class="backdrop" style="--bg: {slide.theme[0]}">
	<div
		class="story"
		style="--bg: {slide.theme[0]}; --fg: {slide.theme[1]}; --accent: {slide.theme[2]}"
		role="region"
		aria-roledescription="story"
		aria-label="Wrapped {data.year}, slide {index + 1} of {slides.length}"
		onpointerdown={down}
		onpointerup={up}
		onpointercancel={cancel}
		onpointerleave={cancel}
	>
		<div class="progress" aria-hidden="true">
			{#each slides as sl, i (sl.key)}
				<span class="seg"><span class="fill" style="transform: scaleX({i < index ? 1 : i === index ? progress : 0})"></span></span>
			{/each}
		</div>
		<div class="controls">
			<button type="button" class="icon" onclick={() => (paused = !paused)} aria-label={paused ? 'Play' : 'Pause'}>{paused ? '▶' : '❚❚'}</button>
			<a class="icon" href="/" aria-label="Close">✕</a>
		</div>
		{#key slide.key}
			<section class="slide" aria-live="polite">
				{@render slide.body()}
			</section>
		{/key}
	</div>
</div>

<style>
	.backdrop {
		position: fixed;
		inset: 0;
		display: grid;
		place-items: center;
		background: radial-gradient(circle at 50% 30%, color-mix(in srgb, var(--bg) 55%, #000) 0%, #050505 75%);
		transition: background 0.6s ease;
		font-family: var(--font);
	}
	.story {
		position: relative;
		width: min(100vw, calc(100dvh * 9 / 16), 520px);
		height: min(100dvh, 925px);
		background: var(--bg);
		color: var(--fg);
		overflow: hidden;
		container-type: size;
		transition: background 0.5s ease, color 0.5s ease;
		user-select: none;
		touch-action: manipulation;
		-webkit-tap-highlight-color: transparent;
		cursor: pointer;
	}
	@media (min-width: 600px) {
		.story {
			border-radius: 18px;
			box-shadow: 0 30px 80px rgba(0, 0, 0, 0.55);
		}
	}
	@media (max-width: 599px) {
		.story {
			width: 100vw;
			height: 100dvh;
		}
	}
	.progress {
		position: absolute;
		top: 10px;
		left: 10px;
		right: 10px;
		display: flex;
		gap: 4px;
		z-index: 3;
	}
	.seg {
		flex: 1;
		height: 3px;
		border-radius: 2px;
		background: color-mix(in srgb, var(--fg) 30%, transparent);
		overflow: hidden;
	}
	.fill {
		display: block;
		height: 100%;
		background: var(--fg);
		transform-origin: left;
	}
	.controls {
		position: absolute;
		top: 22px;
		right: 10px;
		display: flex;
		gap: 4px;
		z-index: 3;
	}
	.icon {
		all: unset;
		width: 32px;
		height: 32px;
		display: grid;
		place-items: center;
		border-radius: 50%;
		font-size: 13px;
		color: var(--fg);
		cursor: pointer;
		opacity: 0.85;
	}
	.icon:hover,
	.icon:focus-visible {
		background: color-mix(in srgb, var(--fg) 15%, transparent);
		opacity: 1;
	}
	.slide {
		position: absolute;
		inset: 0;
		padding: 64px 7cqw 7cqw;
		display: flex;
		flex-direction: column;
		justify-content: center;
	}
	.slide a {
		color: inherit;
	}
	.center {
		text-align: center;
		position: relative;
		z-index: 1;
	}
	.stack {
		display: flex;
		flex-direction: column;
		gap: 2.4cqh;
		position: relative;
		z-index: 1;
	}
	.kicker {
		margin: 0;
		font-size: 4cqw;
		font-weight: 700;
		letter-spacing: 0.08em;
		text-transform: uppercase;
		opacity: 0.85;
	}
	.mega {
		margin: 0;
		font-size: 19cqw;
		line-height: 0.9;
		font-weight: 900;
		letter-spacing: -0.04em;
		color: var(--accent);
	}
	.mega.small {
		font-size: 12cqw;
		color: var(--fg);
		text-shadow: 0 4px 30px rgba(0, 0, 0, 0.25);
	}
	.year {
		margin: 0.2em 0 0.6em;
		font-size: 15cqw;
		font-weight: 900;
		-webkit-text-stroke: 2px var(--fg);
		color: transparent;
		letter-spacing: 0.05em;
	}
	.huge {
		margin: 0;
		font-size: 30cqw;
		line-height: 0.85;
		font-weight: 900;
		letter-spacing: -0.05em;
	}
	.big {
		margin: 0;
		font-size: 8.5cqw;
		line-height: 1.05;
		font-weight: 850;
		letter-spacing: -0.02em;
	}
	.accent {
		color: var(--accent);
	}
	.lead {
		margin: 0;
		font-size: 4.4cqw;
		line-height: 1.4;
		font-weight: 500;
	}
	.hint {
		margin-top: 3em;
		font-size: 3.4cqw;
		opacity: 0.7;
	}
	.soft {
		opacity: 0.75;
	}
	.chips {
		display: flex;
		flex-wrap: wrap;
		gap: 8px;
		justify-content: inherit;
	}
	.center .chips {
		justify-content: center;
		margin-top: 2.5cqh;
	}
	.chip {
		padding: 0.45em 0.9em;
		border-radius: 999px;
		font-size: 3.6cqw;
		font-weight: 700;
		background: color-mix(in srgb, var(--fg) 14%, transparent);
		border: 1px solid color-mix(in srgb, var(--fg) 30%, transparent);
	}
	.card {
		padding: 3.6cqw 4.4cqw;
		border-radius: 14px;
		background: color-mix(in srgb, var(--fg) 10%, transparent);
		border: 1px solid color-mix(in srgb, var(--fg) 22%, transparent);
		font-size: 3.8cqw;
		line-height: 1.35;
	}
	.card p {
		margin: 0.2em 0;
	}
	.card-k {
		font-weight: 800;
		font-size: 3.4cqw;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--accent);
	}
	.card-v {
		font-size: 6.4cqw;
		font-weight: 850;
		line-height: 1.1;
	}
	.card-t {
		font-size: 4.8cqw;
		font-weight: 800;
		line-height: 1.2;
	}
	.facts p {
		margin: 0.35em 0;
		font-size: 4cqw;
	}

	/* Month bars */
	.bars {
		display: grid;
		grid-template-columns: repeat(12, 1fr);
		gap: 1.4cqw;
		height: 38cqh;
		align-items: end;
	}
	.bar-col {
		height: 100%;
		display: flex;
		flex-direction: column;
		justify-content: flex-end;
		align-items: center;
		gap: 6px;
	}
	.bar {
		width: 100%;
		height: var(--h);
		min-height: 3px;
		border-radius: 5px 5px 2px 2px;
		background: color-mix(in srgb, var(--fg) 35%, transparent);
		transform-origin: bottom;
		animation: grow 0.9s cubic-bezier(0.2, 0.9, 0.2, 1) both;
		animation-delay: calc(0.6s + var(--i) * 0.06s);
	}
	.bar.top {
		background: var(--accent);
	}
	.bar-label {
		font-size: 3cqw;
		font-weight: 700;
		opacity: 0.7;
	}

	/* Weekday bars */
	.hbars {
		display: flex;
		flex-direction: column;
		gap: 1.1cqh;
	}
	.hbar-row {
		display: grid;
		grid-template-columns: 10cqw 1fr 9cqw;
		align-items: center;
		gap: 2cqw;
		font-size: 3.6cqw;
		font-weight: 700;
	}
	.hbar {
		height: 3cqh;
		max-height: 26px;
		width: var(--w);
		min-width: 3px;
		border-radius: 4px;
		background: color-mix(in srgb, var(--fg) 40%, transparent);
		transform-origin: left;
		animation: growx 0.9s cubic-bezier(0.2, 0.9, 0.2, 1) both;
		animation-delay: calc(0.5s + var(--i) * 0.07s);
	}
	.hbar.top {
		background: var(--accent);
	}
	.hbar-n {
		text-align: right;
		font-variant-numeric: tabular-nums;
	}

	/* Ranked lists */
	.ranked {
		list-style: none;
		margin: 0;
		padding: 0;
		display: flex;
		flex-direction: column;
		gap: 1.6cqh;
	}
	.ranked li {
		display: grid;
		grid-template-columns: 9cqw auto 1fr auto;
		align-items: center;
		gap: 3cqw;
		font-size: 6cqw;
		font-weight: 850;
		animation-delay: var(--d);
	}
	.ranked.compact li {
		grid-template-columns: 9cqw 1fr auto;
		font-size: 5.4cqw;
	}
	.ranked li:first-child {
		font-size: 8cqw;
	}
	.rank {
		font-size: 0.75em;
		opacity: 0.6;
	}
	.dot {
		width: 0.55em;
		height: 0.55em;
		border-radius: 50%;
		box-shadow: 0 0 0 2px color-mix(in srgb, var(--fg) 40%, transparent);
	}
	.name {
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.n {
		font-size: 0.65em;
		opacity: 0.75;
		font-variant-numeric: tabular-nums;
	}

	/* Merge requests */
	.diff {
		display: flex;
		gap: 5cqw;
		font-size: 8.5cqw;
		font-weight: 900;
		font-variant-numeric: tabular-nums;
	}
	.add {
		color: #3ddc84;
	}
	.del {
		color: #ff5c5c;
	}
	.spark {
		display: flex;
		gap: 1cqw;
		align-items: end;
		height: 10cqh;
	}
	.spark span {
		flex: 1;
		height: var(--h);
		min-height: 2px;
		background: var(--accent);
		border-radius: 2px;
		transform-origin: bottom;
		animation: grow 0.8s ease both;
		animation-delay: calc(1.2s + var(--i) * 0.05s);
	}

	.emoji-hero {
		margin: 0;
		font-size: 34cqw;
		line-height: 1;
		animation: pop 0.9s cubic-bezier(0.3, 1.6, 0.4, 1) both 0.3s;
	}

	/* Lineup poster */
	.poster {
		text-align: center;
		display: flex;
		flex-direction: column;
		gap: 2cqh;
		position: relative;
		z-index: 1;
	}
	.fest {
		margin: 0;
		font-size: 14cqw;
		font-weight: 900;
		letter-spacing: 0.04em;
		color: var(--accent);
		text-shadow: 4px 4px 0 rgba(0, 0, 0, 0.2);
	}
	.lineup {
		margin: 0;
		line-height: 1.15;
		text-transform: uppercase;
		font-weight: 900;
		letter-spacing: -0.01em;
	}
	.act {
		display: inline-block;
		animation-delay: var(--d);
	}
	.sep {
		margin: 0 0.5em;
		font-size: 3.5cqw;
		vertical-align: middle;
		color: var(--accent);
	}

	/* Awards */
	.awards {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 2.6cqw;
	}
	.award {
		padding: 3cqw;
		border-radius: 12px;
		background: color-mix(in srgb, var(--fg) 8%, transparent);
		border: 1px solid color-mix(in srgb, var(--accent) 45%, transparent);
		animation-delay: var(--d);
	}
	.award p {
		margin: 0.15em 0;
	}
	.faces {
		display: flex;
		gap: 4px;
		margin-bottom: 0.4em;
	}
	.award-t {
		font-size: 3.1cqw;
		font-weight: 850;
		text-transform: uppercase;
		letter-spacing: 0.05em;
		color: var(--accent);
	}
	.award-p {
		font-size: 4.2cqw;
		font-weight: 850;
		line-height: 1.15;
	}
	.award-v {
		font-size: 3.3cqw;
		font-weight: 700;
	}
	.award-b {
		font-size: 2.9cqw;
		opacity: 0.75;
		line-height: 1.3;
	}

	/* Summary */
	.summary {
		padding: 6cqw;
		border-radius: 18px;
		background: linear-gradient(140deg, #ff5fa2, #7b2ff7 55%, #1e3cff);
		color: #fff;
		box-shadow: 0 20px 50px rgba(0, 0, 0, 0.4);
	}
	.summary p {
		margin: 0;
	}
	.summary-h {
		font-size: 4.2cqw;
		font-weight: 850;
		margin-bottom: 3cqh !important;
	}
	.grid {
		display: grid;
		grid-template-columns: 1fr 1fr;
		gap: 2.4cqh 4cqw;
		margin-bottom: 2.4cqh;
	}
	.k {
		font-size: 3cqw;
		font-weight: 700;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		opacity: 0.8;
	}
	.v {
		font-size: 6cqw;
		font-weight: 900;
		line-height: 1.1;
		overflow: hidden;
		text-overflow: ellipsis;
		white-space: nowrap;
	}
	.persona {
		margin-bottom: 2cqh !important;
	}
	.heads {
		font-size: 4cqw;
		font-weight: 800;
	}
	.actions {
		display: flex;
		gap: 8px;
		flex-wrap: wrap;
	}
	.actions button,
	.actions a {
		all: unset;
		cursor: pointer;
		padding: 0.7em 1.2em;
		border-radius: 999px;
		font-size: 3.6cqw;
		font-weight: 800;
		background: var(--fg);
		color: var(--bg);
	}
	.actions a {
		background: transparent;
		color: var(--fg);
		box-shadow: inset 0 0 0 2px var(--fg);
	}
	.actions :focus-visible {
		outline: 3px solid var(--accent);
		outline-offset: 2px;
	}
	.small-print {
		font-size: 2.8cqw;
	}

	/* Decoration */
	.blob {
		position: absolute;
		border-radius: 50%;
		filter: blur(2px);
		opacity: 0.85;
		animation: float 9s ease-in-out infinite alternate;
	}
	.b1 {
		width: 80cqw;
		height: 80cqw;
		top: -20cqw;
		right: -30cqw;
		background: radial-gradient(circle at 30% 30%, var(--accent), transparent 65%);
	}
	.b2 {
		width: 70cqw;
		height: 70cqw;
		bottom: -20cqw;
		left: -25cqw;
		background: radial-gradient(circle at 60% 40%, #4cc9f0, transparent 65%);
		animation-duration: 11s;
	}

	/* Entrances */
	.rise {
		animation: rise 0.7s cubic-bezier(0.2, 0.9, 0.2, 1) both;
	}
	.d1 {
		animation-delay: 0.15s;
	}
	.d2 {
		animation-delay: 0.35s;
	}
	.d3 {
		animation-delay: 0.6s;
	}
	.d4 {
		animation-delay: 0.85s;
	}
	.d5 {
		animation-delay: 1.1s;
	}
	@keyframes rise {
		from {
			opacity: 0;
			transform: translateY(24px) scale(0.98);
		}
		to {
			opacity: 1;
			transform: none;
		}
	}
	@keyframes grow {
		from {
			transform: scaleY(0);
		}
	}
	@keyframes growx {
		from {
			transform: scaleX(0);
		}
	}
	@keyframes pop {
		from {
			opacity: 0;
			transform: scale(0.2) rotate(-20deg);
		}
	}
	@keyframes float {
		to {
			transform: translate(-6cqw, 5cqw) scale(1.08);
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.rise,
		.bar,
		.hbar,
		.spark span,
		.emoji-hero,
		.blob {
			animation: none;
		}
	}
</style>
