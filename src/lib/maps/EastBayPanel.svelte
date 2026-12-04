<script>
	import { tick } from "svelte";
	import {
		LAYER_GROUPS,
		CORRIDORS,
		CATCHMENT_STYLE,
		getCatchmentFeature,
		getCorridorFid,
	} from "./LayerConfig.js";
	import { getBusinessDistributions } from "./BusinessData.js";
	import BusinessBarChart from "./BusinessBarChart.svelte";
	import CatchmentQuintile from "./CatchmentQuintile.svelte";
	import { MAP_TOGGLE_IDS } from "./EastBayMap.svelte";
	import ActivityProfile from "$lib/activity/ActivityProfile.svelte";
	import { WINDOWS, loadCorridorMetrics, getActivityEntry, fmtInt } from "$lib/activity/activityData.js";
	import footerLogo from "../../assets/sofc-uoft-logo-blue-colour.svg";

	// Per-dataset threshold (%) below which categories are grouped into
	// "Other" in the stacked bar. Keys are dataset ids from BusinessData.js.
	const GROUP_BELOW = {
		sector: 2,
		employees: 2,
		sales: 2,
	};

	// Per-dataset category names that always go into "Other", alongside the
	// small categories grouped above.
	const OTHER_LABELS = {
		sector: ["Other Services", "Other / Unclassified"],
	};

	// Datasets whose slices are ordered largest to smallest ("Other" last).
	// The rest keep the CSV's column order, which suits the ordered ranges.
	const SORT_BY_VALUE = new Set(["sector"]);

	// The demography group's items double as the field list for the catchment
	// table below — same keys/labels/order as what's mappable, so the two
	// stay in sync automatically.
	const DEMOGRAPHY_ITEMS = LAYER_GROUPS.find(
		(g) => g.id === "demography",
	).items;

	// The activity layers are chosen from the Activity tab, right under the
	// corridor's stat cards, rather than from the Map Layers list.
	const ACTIVITY_GROUP = LAYER_GROUPS.find((g) => g.id === "activity");

	// What's left for the Map Layers list: demography has its own section,
	// activity sits in the Activity tab, and the layers in MAP_TOGGLE_IDS are
	// switches on the map itself. Groups left with no items are dropped, and
	// the section hides if nothing remains.
	const PANEL_LAYER_GROUPS = LAYER_GROUPS.filter(
		(g) => g.id !== "demography" && g.id !== "activity",
	)
		.map((g) => ({
			...g,
			items: g.items.filter((i) => !MAP_TOGGLE_IDS.includes(i.id)),
		}))
		.filter((g) => g.items.length > 0);

	// The three views of the panel, switched by the tab buttons under the
	// header. Only one is shown at a time.
	const TABS = [
		{ id: "activity", label: "Activity" },
		{ id: "business", label: "Business Composition" },
		{ id: "neighbourhood", label: "Neighbourhood Profile" },
	];


	let {
		selectedCorridorId = $bindable(null),
		layerState = $bindable({}),
		activityWindow = $bindable("S3"), // S3 | S1 | both: data period for the Activity layers and charts
		corridors = CORRIDORS,
		// Which tab is open. Bindable so the page can pass it to the map,
		// which sets its camera and catchment area from it.
		activeTab = $bindable("activity"),
	} = $props();

	let descriptionOpen = $state(false);

	// Scroll container for the tab content, and the tab buttons (for
	// arrow-key focus). Plain variables: only read inside handlers.
	let tabContent;

	// The tab buttons float over the top of the scrolling content; the
	// content is padded by their height so its first line starts below them
	// (measured, since the labels can wrap on narrow screens).
	let tabBarHeight = $state(0);
	const tabButtons = [];

	// Activity data shows on the map only while the Activity tab is open.
	// Leaving the tab switches the layer off but remembers which one was on,
	// and coming back switches that one on again.
	let savedActivityId = null;

	function selectTab(id) {
		if (id === activeTab) return;

		if (activeTab === "activity" && layerState.activity) {
			savedActivityId = layerState.activity.activeId ?? null;
			layerState.activity.activeId = null;
		} else if (id === "activity" && layerState.activity && savedActivityId) {
			layerState.activity.activeId = savedActivityId;
			applyCrossGroupExclusion("activity", savedActivityId);
			savedActivityId = null;
		}

		activeTab = id;
		// Each tab starts at its top rather than wherever the last one was.
		if (tabContent) tabContent.scrollTop = 0;
	}

	// Left/Right/Home/End move between tabs, as for a standard tab list.
	function onTabKeydown(e, index) {
		let next = null;
		if (e.key === "ArrowRight") next = (index + 1) % TABS.length;
		else if (e.key === "ArrowLeft") next = (index - 1 + TABS.length) % TABS.length;
		else if (e.key === "Home") next = 0;
		else if (e.key === "End") next = TABS.length - 1;
		if (next === null) return;
		e.preventDefault();
		selectTab(TABS[next].id);
		tabButtons[next]?.focus();
	}

	// Opening moves focus to the description's close button; closing puts it
	// back on the bar, so keyboard users aren't left on a hidden element.
	let descriptionBar;
	let descriptionClose;

	async function openDescription() {
		descriptionOpen = true;
		await tick(); // wait for `inert` to come off before focusing
		descriptionClose?.focus({ preventScroll: true });
	}

	async function closeDescription() {
		descriptionOpen = false;
		await tick();
		descriptionBar?.focus({ preventScroll: true });
	}

	function onWindowKeydown(e) {
		if (e.key === "Escape" && descriptionOpen) closeDescription();
	}

	const selectedCorridor = $derived(
		corridors.find((c) => c.id === selectedCorridorId) ?? null,
	);

	const catchmentFeature = $derived(getCatchmentFeature(selectedCorridorId));

	// The Activity layer chosen on the map also sets the time slice (all, evenings,
	// daytime, weekdays, weekends) shown in the activity charts below.
	const activePeriod = $derived(
		ACTIVITY_GROUP?.items.find((i) => i.id === layerState.activity?.activeId)?.key ?? "all",
	);

	// Headline device estimate for the profile card: one corridor's small metrics file,
	// shared (cached) with the activity charts below. Never blocks first paint.
	let deviceStat = $state(null);
	$effect(() => {
		const entry = getActivityEntry(selectedCorridorId);
		deviceStat = null;
		if (!entry) return;
		let cancelled = false;
		loadCorridorMetrics(entry.id)
			.then((c) => {
				if (!cancelled) deviceStat = c?.segments.S3.summary.devices_per_month ?? null;
			})
			.catch(() => {});
		return () => {
			cancelled = true;
		};
	});

	// Quintile cut points (20th, 40th, 60th, 80th percentile) of each
	// demography field across every corridor's catchment area, so each value
	// in the catchment profile can show which quintile it falls in.
	function quantile(sorted, p) {
		const pos = (sorted.length - 1) * p;
		const lo = Math.floor(pos);
		const hi = Math.ceil(pos);
		return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
	}

	const catchmentQuintiles = $derived.by(() => {
		const features = corridors
			.map((c) => getCatchmentFeature(c.id))
			.filter(Boolean);

		return Object.fromEntries(
			DEMOGRAPHY_ITEMS.map((item) => {
				const values = features
					.map((f) => f.properties?.[item.key])
					.filter((v) => v !== null && v !== undefined && v !== "")
					.map(Number)
					.filter((v) => !Number.isNaN(v))
					.sort((a, b) => a - b);

				if (values.length < 2) return [item.key, null];
				return [
					item.key,
					[0.2, 0.4, 0.6, 0.8].map((p) => quantile(values, p)),
				];
			}),
		);
	});

	// Business-composition distributions (sector, employee range, sales
	// range, own/lease) — loaded from static CSVs and joined by FID, same
	// as the catchment-area lookup above. Fetched async, so this is tracked
	// as state and refreshed via an effect rather than a plain $derived.
	// Lives here rather than in the tab, so switching tabs doesn't refetch.
	let businessDistributions = $state([]);
	let businessDistributionsLoading = $state(false);

	$effect(() => {
		const fid = getCorridorFid(selectedCorridorId);

		if (fid === null || fid === undefined) {
			businessDistributions = [];
			businessDistributionsLoading = false;
			return;
		}

		let cancelled = false;
		businessDistributionsLoading = true;

		getBusinessDistributions(fid).then((result) => {
			if (cancelled) return;
			businessDistributions = result ?? [];
			businessDistributionsLoading = false;
		});

		return () => {
			cancelled = true;
		};
	});

	// Light heuristic formatting keyed off each demography item's field name,
	// so the table reads naturally (currency, %, etc.) without hand-writing a
	// format rule per field.
	function formatDemographyValue(item, value) {
		if (value === null || value === undefined || Number.isNaN(value)) {
			return "—";
		}
		if (item.key.includes("share")) {
			return `${(value * 100).toLocaleString(undefined, {
				maximumFractionDigits: 1,
			})}%`;
		}
		if (
			item.key.includes("income") ||
			item.key.includes("value") ||
			item.key.includes("rent") ||
			item.key.includes("purchasing_power")
		) {
			return `$${Math.round(value).toLocaleString()}`;
		}
		if (item.key === "avg_household_size") {
			return value.toLocaleString(undefined, { maximumFractionDigits: 2 });
		}
		return Math.round(value).toLocaleString();
	}

	function setExclusive(groupId, itemId) {
		if (groupId === "activity" && !selectedCorridorId) return;
		const current = layerState[groupId]?.activeId ?? null;
		const next = current === itemId ? null : itemId;
		layerState[groupId].activeId = next;
		applyCrossGroupExclusion(groupId, next);
	}

	function setExclusiveFromSelect(groupId, value) {
		const next = value || null;
		layerState[groupId].activeId = next;
		applyCrossGroupExclusion(groupId, next);
	}

	function clearOtherExclusiveLayers(except) {
		if (except !== "demography") layerState.demography.activeId = null;
		if (except !== "activity") layerState.activity.activeId = null;
	}

	function applyCrossGroupExclusion(groupId, next) {
		if (!next) return;
		if (groupId !== "demography" && groupId !== "activity") return;
		clearOtherExclusiveLayers(groupId);
	}

	function toggleNonExclusive(groupId, itemId) {
		layerState[groupId][itemId] = !layerState[groupId][itemId];
	}

	function isOn(group, item) {
		if (group.exclusive) {
			return layerState[group.id]?.activeId === item.id;
		}
		return layerState[group.id]?.[item.id] ?? false;
	}
</script>

<svelte:window onkeydown={onWindowKeydown} />

{#snippet breaksLegend(item, suffix = "")}
	<svg class="legend" width="100%" height="40">
		{#each item.colors as color, i}
			<rect
				x={i * 20 + "%"}
				y="0"
				width="20%"
				height="20"
				fill={color}
				stroke="white"
				stroke-width="1"
				opacity="0.7"
			/>
		{/each}

		{#each item.breaks as value, i}
			<text
				class="legend-label"
				x={`${(i + 1) * 20}%`}
				y="35"
				text-anchor="middle"
			>
				{#if i === 0}
					&lt;{value.toLocaleString()}{suffix}
				{:else if i === item.breaks.length - 1}
					&gt;{value.toLocaleString()}{suffix}
				{:else}
					{value.toLocaleString()}{suffix}
				{/if}
			</text>
		{/each}
	</svg>
{/snippet}

{#snippet noCorridor(what)}
	<p class="empty-state">
		Select a corridor above or click on the map to view its {what}.
	</p>
{/snippet}

<aside class="panel">
	<!-- ── Header (fixed): title + corridor selector ───────────────────── -->
	<header class="panel-header">
		<h1 class="header-title">Business Corridor Map</h1>
		<p class="header-subtitle">City of Oakland</p>

		<!-- The corridor name doubles as the selector: a transparent native
		     <select> sits over the title, so it opens the usual picker. -->
		<div class="corridor-picker" class:empty={!selectedCorridor}>
			<span class="corridor-title" aria-hidden="true">
				{selectedCorridor?.name ?? "Select a corridor or click on the map"}
			</span>
			<svg class="corridor-chevron" viewBox="0 0 10 6" aria-hidden="true">
				<path d="M0 0l5 6 5-6z" />
			</svg>
			<select
				class="corridor-picker-select"
				value={selectedCorridorId ?? ""}
				onchange={(e) => {
					selectedCorridorId = e.currentTarget.value || null;
				}}
				aria-label="Corridor"
			>
				<option value="">Select a corridor or click on the map</option>
				{#each corridors as corridor (corridor.id)}
					<option value={corridor.id}>{corridor.name}</option>
				{/each}
				{#if corridors.length === 0}
					<option value="" disabled>(Corridors not yet loaded)</option>
				{/if}
			</select>
		</div>
	</header>

	<!-- ── Body: fixed tab buttons over scrolling content. The project
	     description slides up over both when opened. ─────────────────── -->
	<div class="panel-body">
		<div
			class="tab-bar"
			role="tablist"
			aria-label="Corridor profile"
			bind:clientHeight={tabBarHeight}
		>
			{#each TABS as tab, i (tab.id)}
				<button
					type="button"
					role="tab"
					id={`tab-${tab.id}`}
					class="tab-btn"
					class:active={activeTab === tab.id}
					aria-selected={activeTab === tab.id}
					aria-controls="panel-tabpanel"
					tabindex={activeTab === tab.id ? 0 : -1}
					bind:this={tabButtons[i]}
					onclick={() => selectTab(tab.id)}
					onkeydown={(e) => onTabKeydown(e, i)}
				>
					{tab.label}
				</button>
			{/each}
		</div>

		<div
			class="tab-content"
			id="panel-tabpanel"
			role="tabpanel"
			aria-labelledby={`tab-${activeTab}`}
			tabindex="0"
			style:padding-top="{tabBarHeight}px"
			bind:this={tabContent}
		>
			{#if activeTab === "activity"}
				<!-- ── Activity layers + device estimate ─────────────── -->
				<section class="panel-section visitors-section">
					{#if selectedCorridor}
						{#if ACTIVITY_GROUP}
							<div class="profile-activity">
								<div class="label-row heading-row">
									<h2 class="section-heading">Visitors</h2>
									<!-- Hover (or keyboard focus) shows the note. -->
									<span class="info">
										<button
											type="button"
											class="info-btn"
											aria-label="About the visitors map"
											aria-describedby="visitors-tip"
										>
											<svg viewBox="0 0 16 16" aria-hidden="true">
												<circle cx="8" cy="8" r="7" />
												<path d="M8 7v4.5" />
												<circle class="info-dot" cx="8" cy="4.6" r="0.9" />
											</svg>
										</button>
										<span id="visitors-tip" class="info-tip" role="tooltip">
											Share of the corridor's estimated visitors from each census block group.
										</span>
									</span>
								</div>
								<span class="layer-group-label">Time frame</span>
								<div class="activity-grid">
									{#each ACTIVITY_GROUP.items as item (item.id)}
										<button
											type="button"
											class="activity-btn"
											class:active={isOn(ACTIVITY_GROUP, item)}
											onclick={() => setExclusive(ACTIVITY_GROUP.id, item.id)}
										>
											{item.label}
										</button>
									{/each}
								</div>

								<div class="window-switch">
									<div class="label-row">
										<span class="layer-group-label">Time period</span>
										<!-- Hover (or keyboard focus) shows the note. -->
										<span class="info">
											<button
												type="button"
												class="info-btn"
												aria-label="About the time periods"
												aria-describedby="time-period-tip"
											>
												<svg viewBox="0 0 16 16" aria-hidden="true">
													<circle cx="8" cy="8" r="7" />
													<path d="M8 7v4.5" />
													<circle class="info-dot" cx="8" cy="4.6" r="0.9" />
												</svg>
											</button>
											<span id="time-period-tip" class="info-tip" role="tooltip">
												The 2019–22 and 2023–25 data come from different providers, so
												they are shown separately; Jan–Jun 2023 is not included.
											</span>
										</span>
									</div>
									<div class="activity-grid" role="group" aria-label="Time period for the map layer and charts">
										{#each WINDOWS as w (w.id)}
											<button
												type="button"
												class="activity-btn"
												class:active={activityWindow === w.id}
												onclick={() => (activityWindow = w.id)}
											>
												{w.label}
											</button>
										{/each}
									</div>
								</div>

								{#if layerState.activity?.activeId}
									{@const selectedActivityItem = ACTIVITY_GROUP.items.find(
										(item) => item.id === layerState.activity.activeId,
									)}
									{#if selectedActivityItem}
										{@render breaksLegend(selectedActivityItem, "%")}
									{/if}
								{/if}
							</div>
						{/if}

						<p class="device-stat">
							<span class="device-stat-label">Estimated Number of Devices Sampled / Month</span>
							<span class="device-stat-value" class:placeholder={deviceStat === null}>
								{deviceStat !== null ? `≈ ${fmtInt(deviceStat)}` : "—"}
							</span>
						</p>
					{:else}
						{@render noCorridor("activity profile")}
					{/if}
				</section>

				{#if selectedCorridor}
					<div class="divider"></div>

					<section class="panel-section">
						<h2 class="section-heading">Activity Profile</h2>
						<ActivityProfile
							selectedCorridorId={selectedCorridorId}
							period={activePeriod}
							windowId={activityWindow}
						/>
					</section>
				{/if}
			{:else if activeTab === "business"}
				<!-- ── Business composition ───────────────────────────── -->
				<section class="panel-section">
					{#if !selectedCorridor}
						{@render noCorridor("business composition")}
					{:else if businessDistributionsLoading}
						<p class="empty-state">Loading business composition…</p>
					{:else if businessDistributions.length === 0}
						<p class="empty-state">No business data found for this corridor.</p>
					{:else}
						{#each businessDistributions as dataset (dataset.id)}
							<BusinessBarChart
								title={dataset.label}
								categories={dataset.categories}
								groupBelow={GROUP_BELOW[dataset.id] ?? 0}
								otherLabels={OTHER_LABELS[dataset.id] ?? []}
								sortByValue={SORT_BY_VALUE.has(dataset.id)}
							/>
						{/each}
					{/if}
				</section>
			{:else if activeTab === "neighbourhood"}
				<!-- ── Catchment area (neighbourhood) profile ─────────── -->
				<section class="panel-section">
					{#if !selectedCorridor}
						{@render noCorridor("catchment area's demographic profile")}
					{:else if !catchmentFeature}
						<p class="empty-state">
							No catchment area data found for this corridor.
						</p>
					{:else}
						<div class="catchment-rows">
							{#each DEMOGRAPHY_ITEMS as item (item.id)}
								<CatchmentQuintile
									label={item.label}
									value={catchmentFeature.properties[item.key]}
									breaks={catchmentQuintiles[item.key]}
									format={(v) => formatDemographyValue(item, v)}
								/>
							{/each}
						</div>

						<div class="catchment-legend catchment-notes">
							<span
								class="catchment-swatch"
								style={`border-color: ${CATCHMENT_STYLE.outlineColor};`}
							>
								<span
									class="catchment-swatch-fill"
									style={`background: ${CATCHMENT_STYLE.fillColor}; opacity: ${CATCHMENT_STYLE.fillOpacity};`}
								></span>
							</span>
							<span class="catchment-legend-label">Catchment area boundary</span>
						</div>

						<p class="section-desc quintile-caption">
							The five dots after each value show which fifth of all
							catchment areas it falls in, from lowest to highest.
						</p>
					{/if}
				</section>

				<!-- Map Layers list: empty (and hidden) while every remaining
				     layer lives on the map's own switches. -->
				{#if PANEL_LAYER_GROUPS.length > 0}
					<div class="divider"></div>
					<section class="panel-section">
						<h2 class="section-heading">Map Layers</h2>

						{#each PANEL_LAYER_GROUPS as group (group.id)}
							<div class="layer-group">
								<span class="layer-group-label">{group.label}</span>

								{#if group.ui === "dropdown"}
									<div class="select-wrapper">
										<select
											class="corridor-select layer-select"
											value={layerState[group.id]?.activeId ?? ""}
											onchange={(e) =>
												setExclusiveFromSelect(
													group.id,
													e.currentTarget.value,
												)}
											aria-label={`Select ${group.label} layer`}
										>
											<option value="">None</option>
											{#each group.items as item (item.id)}
												<option value={item.id}>{item.label}</option>
											{/each}
										</select>

										<svg
											class="select-arrow"
											viewBox="0 0 10 6"
											aria-hidden="true"
										>
											<path d="M0 0l5 6 5-6z" />
										</svg>
									</div>

									{#if group.id === "demography" && layerState.demography?.activeId}
										{@const selectedItem = group.items.find(
											(item) =>
												item.id === layerState.demography.activeId,
										)}

										{#if selectedItem}
											{@render breaksLegend(selectedItem)}
										{/if}
									{/if}
								{:else if group.ui === "radio-toggles"}
									<div class="activity-grid">
										{#each group.items as item (item.id)}
											<button
												type="button"
												class="activity-btn"
												class:active={isOn(group, item)}
												onclick={() => setExclusive(group.id, item.id)}
											>
												{item.label}
											</button>
										{/each}
									</div>
								{:else}
									{#each group.items as item (item.id)}
										<label class="layer-toggle">
											<span
												class="toggle-track"
												class:on={isOn(group, item)}
											>
												<input
													type="checkbox"
													checked={isOn(group, item)}
													onchange={() =>
														toggleNonExclusive(
															group.id,
															item.id,
														)}
													class="sr-only"
												/>
												<span class="toggle-thumb"></span>
											</span>
											<span class="layer-label">{item.label}</span>
										</label>
									{/each}
								{/if}
							</div>
						{/each}
					</section>
				{/if}
			{/if}
		</div>

		<!-- ── Project description bar (closed state). Sits inside the body,
		     so the open description covers it along with the tabs. ──── -->
		<button
			type="button"
			class="description-bar"
			aria-expanded={descriptionOpen}
			aria-controls="project-description"
			bind:this={descriptionBar}
			onclick={openDescription}
		>
			<span>Project Description</span>
			<svg class="description-icon" viewBox="0 0 10 6" aria-hidden="true">
				<path d="M0 6l5-6 5 6z" />
			</svg>
		</button>

		<!-- ── Project description (open): covers tabs, content and bar ─── -->
		<div
			id="project-description"
			class="description-overlay"
			class:open={descriptionOpen}
			role="region"
			aria-labelledby="project-description-title"
			inert={!descriptionOpen}
		>
			<div class="description-header">
				<h2 id="project-description-title" class="description-title">
					Project Description
				</h2>
				<button
					type="button"
					class="description-close"
					aria-label="Close project description"
					bind:this={descriptionClose}
					onclick={closeDescription}
				>
					<svg viewBox="0 0 10 10" aria-hidden="true">
						<path d="M1 1l8 8M9 1l-8 8" />
					</svg>
				</button>
			</div>

			<div class="description-body">
				<p class="description-text">
					Project description coming soon. This map brings together
					visitor activity, business composition and catchment-area
					demographics for each of Oakland's business corridors.
				</p>
				<p class="description-authors">Author One, Author Two &middot; 2026</p>
			</div>
		</div>
	</div>

	<!-- ── Footer (fixed): logo ────────────────────────────────────────── -->
	<footer class="panel-footer">
		<a
			class="footer-logo"
			href="https://schoolofcities.utoronto.ca/"
			target="_blank"
			rel="noopener noreferrer"
		>
			<img src={footerLogo} alt="University of Toronto School of Cities" />
		</a>
	</footer>
</aside>

<style>
	/*
		Minimal, mostly greyscale look (after the wireframe): dark grey type,
		thin grey rules, white surfaces. Selection is shown with a darker
		outline and bold text rather than colour fills. Brand green is kept
		for small accents only (focus rings, catchment legend), and gold for
		switches, matching the switches on the map.
	*/
	.panel {
		--ink: #333333; /* titles, active states */
		--text: #444444; /* body copy */
		--muted: #777777; /* captions, labels */
		--line: #d4d4d4; /* outlines and rules within a section */
		--rule: #000000; /* lines between sections */
		--wash: #f5f5f5; /* hover */
		--oak-green: rgb(44, 104, 61);
		--oak-green-dark: #1e4a2a; /* table values (business + catchment) */
		--oak-green-tint: #eaf1ec; /* table row rules */
		--oak-gold: rgb(234, 197, 85);

		/* Header, tabs, description bar and footer stay put; only the
		   tab content (and the open description) scroll. */
		display: flex;
		flex-direction: column;
		width: 100%;
		height: 100%;
		background: #fff;
		color: var(--text);
		/* Open Sans only; everything inside inherits it. "OpenSans" covers
		   the name the map's popup style already uses. */
		font-family: "Open Sans", OpenSans, sans-serif;
		font-size: 0.8rem;
		overflow: hidden;
	}

	/* ── Header ─────────────────────────────────────────────────────────── */

	.panel-header {
		flex-shrink: 0;
		padding: 18px 16px 14px;
		background: #fff;
		border-bottom: 1px solid var(--rule);
	}

	.header-title {
		font-weight: 700;
		font-size: 1.3rem;
		line-height: 1.2;
		color: var(--ink);
		margin: 0 0 4px;
	}

	.header-subtitle {
		font-weight: 600;
		font-size: 0.85rem;
		color: var(--muted);
		margin: 0 0 14px;
	}

	/* ── Corridor picker (title-style dropdown) ─────────────────────────── */

	.corridor-picker {
		position: relative;
		display: flex;
		align-items: baseline;
		gap: 8px;
		padding: 2px 0;
		border-radius: 4px;
	}

	/* Kept below the project title's size (1.3rem; 1.05rem on mobile). */
	.corridor-title {
		font-weight: 700;
		font-size: 1.1rem;
		line-height: 1.25;
		color: var(--ink);
	}

	.corridor-picker.empty .corridor-title {
		font-weight: 400;
		font-size: 0.95rem;
		color: var(--muted);
	}

	.corridor-chevron {
		flex-shrink: 0;
		width: 10px;
		height: 6px;
		fill: var(--ink);
		transform: translateY(-2px);
	}

	/* Invisible but covers the title, so a click anywhere on it opens the
	   native picker (and keyboard / screen readers get a real <select>). */
	.corridor-picker-select {
		position: absolute;
		inset: 0;
		width: 100%;
		height: 100%;
		opacity: 0;
		cursor: pointer;
		font-size: 1rem; /* stops iOS zooming in on focus */
		appearance: none;
		-webkit-appearance: none;
	}

	.corridor-picker:hover .corridor-title {
		text-decoration: underline;
		text-decoration-color: var(--line);
		text-underline-offset: 4px;
	}

	.corridor-picker:has(.corridor-picker-select:focus-visible) {
		outline: 2px solid var(--oak-green);
		outline-offset: 3px;
	}

	/* ── Body: tabs + scrolling content (+ description overlay) ─────────── */

	.panel-body {
		position: relative;
		flex: 1;
		min-height: 0;
		display: flex;
		flex-direction: column;
		/* Clips the description while it slides in from below. */
		overflow: hidden;
	}

	/* Floats over the top of the content, which scrolls underneath. No
	   background of its own: only the buttons cover the content, and clicks
	   in the gaps between them pass through to it. */
	.tab-bar {
		position: absolute;
		top: 0;
		left: 0;
		right: 0;
		z-index: 2;
		display: flex;
		gap: 6px;
		padding: 10px 16px;
		pointer-events: none;
	}

	.tab-btn {
		flex: 1 1 auto;
		border: 1px solid var(--line);
		background: #fff;
		color: var(--text);
		padding: 7px 8px;
		font-family: inherit;
		font-size: 0.75rem;
		line-height: 1.2;
		border-radius: 999px;
		cursor: pointer;
		pointer-events: auto;
		transition: border-color 0.15s;
	}

	.tab-btn:hover:not(.active) {
		border-color: var(--muted);
	}

	.tab-btn.active {
		border-color: var(--ink);
		color: var(--ink);
		font-weight: 700;
	}

	.tab-btn:focus-visible,
	.description-bar:focus-visible,
	.activity-btn:focus-visible {
		outline: 2px solid var(--oak-green);
		outline-offset: 2px;
	}

	.tab-content {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		overflow-x: hidden;
		scrollbar-width: thin;
		scrollbar-color: var(--line) transparent;
	}

	.tab-content:focus-visible {
		outline: 2px solid var(--oak-green);
		outline-offset: -2px;
	}

	/* ── Project description ────────────────────────────────────────────── */

	.description-overlay {
		position: absolute;
		inset: 0;
		z-index: 5;
		display: flex;
		flex-direction: column;
		background: #fff;
		transform: translateY(100%);
		visibility: hidden;
		transition:
			transform 0.25s ease,
			visibility 0s linear 0.25s;
	}

	.description-overlay.open {
		transform: none;
		visibility: visible;
		transition:
			transform 0.25s ease,
			visibility 0s;
	}

	/* The bar and the open description's header share one look, so opening
	   reads as the bar sliding up to the top of the panel. */
	.description-bar,
	.description-header {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 12px;
		padding: 10px 16px;
		background: #fff;
		color: var(--ink);
		font-family: inherit;
		font-size: 0.8rem;
		font-weight: 400;
	}

	.description-bar {
		width: 100%;
		border: none;
		border-top: 1px solid var(--rule);
		text-align: left;
		cursor: pointer;
	}

	.description-bar:hover {
		background: var(--wash);
	}

	.description-title {
		margin: 0;
		font: inherit;
	}

	.description-icon {
		display: block;
		width: 10px;
		height: 6px;
		fill: var(--ink);
	}

	.description-close {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 26px;
		height: 26px;
		margin: -4px -6px -4px 0;
		padding: 0;
		border: none;
		border-radius: 50%;
		background: transparent;
		cursor: pointer;
	}

	.description-close:hover {
		background: var(--wash);
	}

	.description-close:focus-visible {
		outline: 2px solid var(--oak-green);
		outline-offset: 1px;
	}

	.description-close svg {
		width: 11px;
		height: 11px;
		fill: none;
		stroke: var(--ink);
		stroke-width: 1.4;
		stroke-linecap: round;
	}

	.description-body {
		flex: 1;
		min-height: 0;
		overflow-y: auto;
		padding: 4px 16px 16px;
		scrollbar-width: thin;
		scrollbar-color: var(--line) transparent;
	}

	.description-text {
		font-size: 0.8rem;
		line-height: 1.6;
		margin: 0 0 12px;
	}

	.description-authors {
		font-size: 0.72rem;
		color: var(--muted);
		margin: 0;
	}

	/* ── Footer ─────────────────────────────────────────────────────────── */

	.panel-footer {
		flex-shrink: 0;
		display: flex;
		align-items: center;
		padding: 12px 16px;
		border-top: 1px solid var(--rule);
		background: #fff;
	}

	.footer-logo {
		display: block;
	}

	.footer-logo img {
		display: block;
		height: 36px;
		width: auto;
		max-width: 100%;
	}

	@media (prefers-reduced-motion: reduce) {
		.description-overlay,
		.description-overlay.open {
			transition: none;
		}
	}

	/* Stacked mobile layout: the map sits between the header and the rest of
	   the panel. The panel box steps aside (display: contents), so the
	   header, body and footer become items of the page's column layout,
	   ordered around the map (order 1, set in +page.svelte). The fixed parts
	   are also tightened to leave room for the content. */
	@media (max-width: 768px) {
		.panel {
			display: contents;
		}
		.panel-header {
			order: 0;
			padding: 10px 12px;
		}
		.panel-body {
			order: 2;
			flex: 1;
			min-height: 0;
			background: #fff;
			border-top: 1px solid var(--rule);
		}
		.panel-footer {
			order: 3;
			padding: 6px 12px;
		}
		.header-title {
			font-size: 1.05rem;
		}
		.corridor-title {
			font-size: 0.95rem;
		}
		.header-subtitle {
			margin-bottom: 8px;
		}
		.tab-bar {
			padding: 8px 12px;
		}
		.description-bar,
		.description-header {
			padding: 8px 12px;
		}
		.footer-logo img {
			height: 24px;
		}
	}

	/* ── Sections ───────────────────────────────────────────────────────── */

	.divider {
		height: 1px;
		margin: 0 16px;
		background: var(--rule);
		flex-shrink: 0;
	}

	.panel-section {
		padding: 16px;
		flex-shrink: 0;
	}

	/* The first section in each tab sits close under the tab buttons. */
	.tab-content > .panel-section:first-child {
		padding-top: 4px;
	}

	.section-heading {
		font-weight: 700;
		font-size: 0.9rem;
		color: var(--ink);
		margin: 0 0 10px;
	}

	.section-desc {
		font-size: 0.72rem;
		color: var(--muted);
		margin: 0 0 10px;
		line-height: 1.5;
	}

	.empty-state {
		font-size: 0.75rem;
		color: var(--muted);
		line-height: 1.5;
		margin: 0;
	}

	/* ── Dropdowns in the Map Layers list ───────────────────────────────── */

	.select-wrapper {
		position: relative;
	}

	.corridor-select {
		width: 100%;
		padding: 7px 28px 7px 10px;
		font-family: inherit;
		font-size: 0.75rem;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: #fff;
		color: var(--text);
		appearance: none;
		-webkit-appearance: none;
		cursor: pointer;
		box-sizing: border-box;
	}

	.corridor-select:focus-visible {
		outline: 2px solid var(--oak-green);
		outline-offset: 1px;
	}

	.select-arrow {
		position: absolute;
		right: 10px;
		top: 50%;
		transform: translateY(-50%);
		width: 10px;
		height: 6px;
		fill: var(--ink);
		pointer-events: none;
	}

	/* ── Layer toggles ──────────────────────────────────────────────────── */

	.layer-group {
		margin-bottom: 12px;
	}

	.layer-group:last-child {
		margin-bottom: 0;
	}

	.layer-group-label {
		display: block;
		font-size: 0.72rem;
		font-weight: 600;
		color: var(--muted);
		margin-bottom: 6px;
	}

	.layer-toggle {
		display: flex;
		align-items: center;
		gap: 9px;
		padding: 4px 0;
		cursor: pointer;
		user-select: none;
	}

	/* Screen-reader only — visually hidden checkbox */
	.sr-only {
		position: absolute;
		width: 1px;
		height: 1px;
		overflow: hidden;
		clip: rect(0 0 0 0);
		white-space: nowrap;
	}

	.toggle-track {
		position: relative;
		display: inline-flex;
		align-items: center;
		width: 30px;
		height: 16px;
		border-radius: 8px;
		background: var(--line);
		flex-shrink: 0;
		transition: background 0.2s;
		cursor: pointer;
	}

	.toggle-track.on {
		background: var(--oak-gold);
	}

	.toggle-thumb {
		position: absolute;
		left: 2px;
		width: 12px;
		height: 12px;
		border-radius: 50%;
		background: #fff;
		transition: left 0.2s;
	}

	.toggle-track.on .toggle-thumb {
		left: 16px;
	}

	.layer-label {
		font-size: 0.77rem;
		color: var(--text);
		line-height: 1.3;
	}

	/* ── Activity layer and time-period buttons ─────────────────────────── */

	.activity-grid {
		display: flex;
		flex-wrap: wrap;
		gap: 6px;
	}

	.activity-btn {
		border: 1px solid var(--line);
		background: #fff;
		color: var(--text);
		padding: 5px 10px;
		font-size: 0.72rem;
		font-family: inherit;
		border-radius: 999px;
		line-height: 1.2;
		cursor: pointer;
		transition: border-color 0.15s;
	}

	.activity-btn:hover:not(.active) {
		border-color: var(--muted);
	}

	.activity-btn.active {
		border-color: var(--ink);
		color: var(--ink);
		font-weight: 700;
	}

	.activity-btn:disabled {
		opacity: 0.5;
		cursor: not-allowed;
	}

	.profile-activity {
		margin-top: 0;
	}

	/* A section heading with an (i) beside it: the heading's own bottom
	   margin moves to the row. */
	.label-row.heading-row {
		margin-bottom: 10px;
	}

	.heading-row .section-heading {
		margin-bottom: 0;
	}

	.window-switch {
		margin-top: 14px;
	}

	/* Extra room between the Time period buttons and the legend. */
	.profile-activity .legend {
		margin-top: 20px;
	}

	/* Label with an (i) button beside it; the note shows on hover or focus. */
	.label-row {
		display: flex;
		align-items: center;
		gap: 5px;
		margin-bottom: 6px;
	}

	.label-row .layer-group-label {
		margin-bottom: 0;
	}

	.info {
		position: relative;
		display: inline-flex;
	}

	.info-btn {
		display: flex;
		align-items: center;
		justify-content: center;
		width: 16px;
		height: 16px;
		padding: 0;
		border: none;
		border-radius: 50%;
		background: transparent;
		cursor: pointer;
	}

	.info-btn svg {
		width: 13px;
		height: 13px;
		fill: none;
		stroke: var(--muted);
		stroke-width: 1.3;
		stroke-linecap: round;
	}

	.info-btn .info-dot {
		fill: var(--muted);
		stroke: none;
	}

	.info-btn:hover svg,
	.info-btn:focus-visible svg {
		stroke: var(--ink);
	}

	.info-btn:hover .info-dot,
	.info-btn:focus-visible .info-dot {
		fill: var(--ink);
	}

	.info-btn:focus-visible {
		outline: 2px solid var(--oak-green);
		outline-offset: 1px;
	}

	/* Opens below the icon, toward the right, so the panel's edge
	   doesn't clip it. */
	.info-tip {
		position: absolute;
		top: calc(100% + 6px);
		left: -8px;
		z-index: 3;
		width: 220px;
		max-width: calc(100vw - 48px);
		padding: 8px 10px;
		border: 1px solid var(--line);
		border-radius: 6px;
		background: #fff;
		box-shadow: 0 2px 8px rgba(0, 0, 0, 0.12);
		color: var(--text);
		font-size: 0.7rem;
		font-weight: 400;
		line-height: 1.45;
		opacity: 0;
		visibility: hidden;
		pointer-events: none;
		transition:
			opacity 0.12s,
			visibility 0s linear 0.12s;
	}

	/* Shows only while hovered (or reached with the keyboard, which
	   doesn't trigger on mouse clicks), so clicking doesn't pin it open. */
	.info:hover .info-tip,
	.info-btn:focus-visible + .info-tip {
		opacity: 1;
		visibility: visible;
		transition: opacity 0.12s;
	}

	/* ── Device estimate ────────────────────────────────────────────────── */

	/* Single headline figure at the foot of the section, under the
	   legend: label left, value right, on one line. */
	.device-stat {
		display: flex;
		align-items: baseline;
		justify-content: space-between;
		gap: 12px;
		margin: 10px 0 0;
	}

	/* Less room under the device line, before the divider. */
	.panel-section.visitors-section {
		padding-bottom: 6px;
	}

	.device-stat-label {
		font-size: 0.72rem;
		color: var(--muted);
	}

	.device-stat-value {
		font-weight: 700;
		font-size: 0.72rem;
		color: var(--ink);
	}

	.device-stat-value.placeholder {
		color: var(--line);
	}

	/* ── Catchment area profile ─────────────────────────────────────────── */

	.catchment-legend {
		display: flex;
		align-items: center;
		gap: 8px;
		margin-bottom: 10px;
	}

	/* Legend and dot note sit below the catchment table. */
	.catchment-notes {
		margin-top: 24px;
		margin-bottom: 6px;
	}

	.catchment-swatch {
		position: relative;
		display: inline-block;
		flex-shrink: 0;
		width: 20px;
		height: 14px;
		border: 2px dotted; /* color set inline via CATCHMENT_STYLE */
		border-radius: 2px;
		overflow: hidden;
		background: #fff;
	}

	.catchment-swatch-fill {
		position: absolute;
		inset: 0;
	}

	.catchment-legend-label {
		font-size: 0.72rem;
		color: var(--muted);
	}

	.quintile-caption {
		margin: 0;
	}

	.legend {
		margin-top: 0.5rem;
		display: block;
	}

	.legend-label {
		font-size: 0.6rem;
		fill: var(--muted);
		font-family: inherit;
	}
</style>