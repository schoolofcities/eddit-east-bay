<script>
	import { tick } from "svelte";
	import {
		LAYER_GROUPS,
		CORRIDORS,
		getCatchmentFeature,
		getCorridorFid,
	} from "./LayerConfig.js";
	import { getBusinessDistributions } from "./BusinessData.js";
	import BusinessBarChart from "./BusinessBarChart.svelte";
	import CatchmentQuintile from "./CatchmentQuintile.svelte";
	import { MAP_TOGGLE_IDS } from "./EastBayMap.svelte";
	import ActivityProfile from "$lib/activity/ActivityProfile.svelte";
	import { WINDOWS, loadMeta, loadCorridorMetrics, getActivityEntry, fmtInt } from "$lib/activity/activityData.js";
	import headerLogo from "../../assets/sofc-uoft-logo-blue-colour.svg";
	import oaklandCensus from "../../data/census/OAK_BG.geo.json";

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

	// Label of the averaged time-period button, as shown on the button, for
	// the Time period tooltip.
	const BOTH_WINDOW_LABEL = WINDOWS.find((w) => w.id === "both")?.label ?? "Both";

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
		// True when the page shows the activity charts in their own panel to
		// the right of the map (wide screens). The Activity tab then keeps only
		// the summary; on narrow screens it shows everything, as before.
		splitActivity = false,
	} = $props();

	let descriptionOpen = $state(false);

	// Scroll container for the tab content, and the tab buttons (for
	// arrow-key focus). Plain variables: only read inside handlers.
	let tabContent;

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

	// Number of corridors in the activity data, for the Methodology note in
	// the project description. Same small shared file the activity charts
	// load; falls back to 21 until (or unless) it arrives.
	let nCorridors = $state(21);
	$effect(() => {
		loadMeta()
			.then((m) => {
				if (m?.n_corridors) nCorridors = m.n_corridors;
			})
			.catch(() => {});
	});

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
	// demography field across every census block group in Oakland
	// (OAK_BG.geo.json), so each value in the catchment profile shows which
	// fifth of the city's block groups it falls in. Worked out once.
	function quantile(sorted, p) {
		const pos = (sorted.length - 1) * p;
		const lo = Math.floor(pos);
		const hi = Math.ceil(pos);
		return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
	}

	const catchmentQuintiles = (() => {
		const features = oaklandCensus.features;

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
	})();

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
	<!-- ── Header (fixed, full width on desktop): title block (title, then
	     "Corridor:" + dropdown) on the left, logo on the right. On phones
	     the two stack around the map instead (see the mobile styles). ── -->
	<header class="panel-header">
		<div class="header-ident">
			<h1 class="header-title">City of Oakland Business Corridor Map</h1>
			<!-- Subtitle line: "Corridor:" and the corridor dropdown. -->
			<div class="header-subtitle">
				<span class="corridor-label" aria-hidden="true">Corridor:</span>
				<!-- The corridor name doubles as the selector: a transparent native
				     <select> sits over the name, so it opens the usual picker. -->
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
			</div>
		</div>

		<a
			class="header-logo"
			href="https://schoolofcities.utoronto.ca/"
			target="_blank"
			rel="noopener noreferrer"
		>
			<img src={headerLogo} alt="University of Toronto School of Cities" />
		</a>
	</header>

	<!-- ── Tab buttons: top of the left column on desktop; on phones, between
	     the header and the map. ───────────────────────────────────────── -->
	<div
		class="tab-bar"
		role="tablist"
		aria-label="Corridor profile"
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

	<!-- ── Body: scrolling tab content, with the project description bar at
	     the bottom. The open description covers both. ───────────────── -->
	<div class="panel-body">
		<div
			class="tab-content"
			id="panel-tabpanel"
			role="tabpanel"
			aria-labelledby={`tab-${activeTab}`}
			tabindex="0"
			bind:this={tabContent}
		>
			{#if activeTab === "activity"}
				<!-- ── Activity layers + device estimate ─────────────── -->
				<section class="panel-section visitors-section">
					{#if selectedCorridor}
						{#if ACTIVITY_GROUP}
							<div class="profile-activity">
								<div class="label-row heading-row">
									<h2 class="section-heading caps-heading">Visits</h2>
									<!-- Hover (or keyboard focus) shows the note. -->
									<span class="info">
										<button
											type="button"
											class="info-btn"
											aria-label="About the visits map"
											aria-describedby="visitors-tip"
										>
											<svg viewBox="0 0 16 16" aria-hidden="true">
												<circle cx="8" cy="8" r="7" />
												<path d="M8 7v4.5" />
												<circle class="info-dot" cx="8" cy="4.6" r="0.9" />
											</svg>
										</button>
										<span id="visitors-tip" class="info-tip" role="tooltip">
											Share of the corridor's estimated visitors from each census block group. Choose from different time frames and periods to see how the corridor's visitors change over time.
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
												“{BOTH_WINDOW_LABEL}” shows the two periods averaged with equal weight.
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
						<h2 class="section-heading caps-heading">Activity Summary</h2>
						<ActivityProfile
							selectedCorridorId={selectedCorridorId}
							period={activePeriod}
							windowId={activityWindow}
							part={splitActivity ? "summary" : "all"}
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
							<!-- Each chart in its own block, so a full-width rule can
							     separate it from the one above. -->
							<div class="business-block">
								<BusinessBarChart
									title={dataset.label}
									categories={dataset.categories}
									groupBelow={GROUP_BELOW[dataset.id] ?? 0}
									otherLabels={OTHER_LABELS[dataset.id] ?? []}
									sortByValue={SORT_BY_VALUE.has(dataset.id)}
								/>
							</div>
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
							<span class="catchment-swatch">
								<span class="catchment-swatch-fill"></span>
							</span>
							<span class="catchment-legend-label">Catchment area</span>
						</div>

						<p class="section-desc quintile-caption">
							The five dots after each value show which fifth of
							Oakland's census block groups it falls in, from lowest
							to highest.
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

		<!-- ── Project description (open): covers the content and bar ──── -->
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

				<h3 class="description-subheading">Methodology</h3>
				<h4 class="description-minorheading">Visitor activity data</h4>
				<ul class="description-list">
					<li>
						Estimates come from <strong>anonymised mobile-device location data</strong>. They describe patterns
						of visits by devices with a known Bay Area home, not counts of people.
					</li>
					<li>
						The data come from <strong>two different providers</strong>: 2019–22 and mid-2023–25. They do not
						overlap and record visits differently, so <strong>levels cannot be joined across the break</strong>.
						Charts draw each period separately.
					</li>
					<li>
						Jan–Jun 2023 is <strong>left out</strong> because its sample is far too small to be reliable.
					</li>
					<li>
						Across the break, only <strong>relative</strong> measures are compared: a corridor's share of all
						{nCorridors} corridors' activity (with a grey uncertainty band) and how corridors rank against each other.
						Repeat visits, weekday/weekend and daytime/evening splits, and district origin are compared within a
						period only.
					</li>
					<li>Home areas are census block groups; values are shown as shares, never raw counts.</li>
				</ul>

				<!-- On phones the logo lives here, at the end of the project
				     description, instead of in a footer bar. Hidden on desktop,
				     where it sits in the header. -->
				<a
					class="description-logo"
					href="https://schoolofcities.utoronto.ca/"
					target="_blank"
					rel="noopener noreferrer"
				>
					<img src={headerLogo} alt="University of Toronto School of Cities" />
				</a>
			</div>
		</div>
	</div>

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

		/* The panel box steps aside: its header and body are placed
		   straight into the page's grid by +page.svelte's layout (header
		   across the top, body in the left column). Colours and type are
		   still inherited from here. */
		display: contents;
		color: var(--text);
		/* Open Sans only; everything inside inherits it. "OpenSans" covers
		   the name the map's popup style already uses. */
		font-family: "Open Sans", OpenSans, sans-serif;
		font-size: 0.8rem;
	}

	/* ── Header ─────────────────────────────────────────────────────────── */

	/* One row across the whole page: title block on the left, logo on
	   the right. */
	.panel-header {
		grid-column: 1 / -1;
		grid-row: 1;
		position: relative;
		z-index: 11;
		display: flex;
		align-items: center;
		justify-content: space-between;
		gap: 24px;
		padding: 10px 16px;
		background: #fff;
		border-bottom: 1px solid var(--rule);
	}

	.header-ident {
		min-width: 0;
	}

	.header-title {
		font-weight: 700;
		font-size: 1.3rem;
		line-height: 1.2;
		color: var(--ink);
		margin: 0;
	}

	/* "Corridor:" followed by the dropdown, at subtitle size. */
	.header-subtitle {
		display: flex;
		align-items: baseline;
		gap: 6px;
		min-width: 0;
		font-weight: 600;
		font-size: 1rem;
		color: var(--muted);
		margin: 8px 0 0;
	}

	.corridor-label {
		flex-shrink: 0;
	}

	.header-logo {
		display: block;
		flex-shrink: 0;
	}

	.header-logo img {
		display: block;
		height: 48px;
		width: auto;
		max-width: 100%;
	}

	/* ── Corridor picker (title-style dropdown) ─────────────────────────── */

	/* Sits in the left column, so its width never moves the centred tab
	   buttons. Names too long for the column are cut with "…". */
	.corridor-picker {
		position: relative;
		display: flex;
		align-items: baseline;
		gap: 6px;
		min-width: 0;
		border-radius: 4px;
	}

	/* Kept below the project title's size (1.3rem; 1.05rem on mobile). */
	/* Subtitle size, darker than the "Corridor:" label. */
	.corridor-title {
		font-weight: 600;
		font-size: 1rem;
		line-height: 1.3;
		color: var(--ink);
		min-width: 0;
		white-space: nowrap;
		overflow: hidden;
		text-overflow: ellipsis;
	}

	.corridor-picker.empty .corridor-title {
		font-weight: 400;
		color: var(--muted);
	}

	.corridor-chevron {
		flex-shrink: 0;
		width: 10px;
		height: 6px;
		fill: var(--ink);
		transform: translateY(-1px);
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

	/* Light underline on hover only; nothing extra when focused. */
	.corridor-picker:hover .corridor-title {
		text-decoration: underline;
		text-decoration-color: var(--line);
		text-underline-offset: 4px;
	}

	.corridor-picker-select:focus {
		outline: none;
	}

	/* ── Body: scrolling content (+ description overlay) ────────────────── */

	/* Left column under the tab buttons, beside the map. */
	.panel-body {
		grid-column: 1;
		grid-row: 3;
		position: relative;
		z-index: 10;
		min-height: 0;
		display: flex;
		flex-direction: column;
		background: #fff;
		border-right: 1px solid var(--rule);
		overflow: hidden;
	}

	/* Tab buttons: a fixed white strip at the top of the left column, with
	   a rule underneath; the content scrolls below it. */
	.tab-bar {
		grid-column: 1;
		grid-row: 2;
		position: relative;
		z-index: 10;
		display: flex;
		gap: 6px;
		padding: 10px 16px;
		background: #fff;
		border-bottom: 1px solid var(--rule);
		border-right: 1px solid var(--rule);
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
		/* Opens and closes instantly, with no animation. */
		visibility: hidden;
	}

	.description-overlay.open {
		visibility: visible;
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

	/* The "Project Description" label, on the bar and on the open
	   description's header: same size and weight as the section headings
	   (e.g. "Visitors"). */
	.description-bar,
	.description-title {
		font-size: 0.9rem;
		font-weight: 700;
	}

	.description-title {
		margin: 0;
		font-family: inherit;
		line-height: inherit;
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

	.description-subheading {
		margin: 20px 0 8px;
		font-size: 0.8rem;
		font-weight: 700;
		color: var(--ink);
	}

	.description-minorheading {
		margin: 0 0 6px;
		font-size: 0.8rem;
		font-weight: 600;
		color: var(--ink);
	}

	/* Plain bullet list, same type as the description text. */
	.description-list {
		margin: 0;
		padding-left: 18px;
		display: flex;
		flex-direction: column;
		gap: 5px;
		font-size: 0.75rem;
		line-height: 1.5;
		color: var(--text);
	}

	/* The global stylesheet gives every <li> its own size (17px), line
	   height and padding; take this list's from the list instead. */
	.description-list li {
		font-size: inherit;
		line-height: inherit;
		color: inherit;
		padding: 0;
	}

	.description-logo {
		display: none;
	}

	.description-list strong {
		color: var(--ink);
	}

	/* Stacked mobile layout: title and dropdown on top, then the tabs, the
	   map and the content (the logo moves into the project description). The header steps aside too (display:
	   contents), so its pieces become items of the page's column and are
	   ordered around the map (order 2, set in +page.svelte). */
	@media (max-width: 768px) {
		.panel-header {
			display: contents;
		}
		/* No rule under the header: it runs straight into the tab strip. */
		.header-ident {
			order: 0;
			padding: 10px 12px 0;
			background: #fff;
		}
		.header-title {
			font-size: 1.05rem;
		}
		/* Between the header and the map. */
		.tab-bar {
			order: 1;
			padding: 8px 12px;
			border-right: none;
		}
		/* Below the map, so it gets a rule along its top too. */
		.panel-body {
			order: 3;
			flex: 1;
			border-right: none;
			border-top: 1px solid var(--rule);
		}
		/* No logo bar on phones: the logo sits at the end of the project
		   description instead. */
		.header-logo {
			display: none;
		}
		.description-logo {
			display: block;
			width: fit-content;
			margin-top: 24px;
		}
		.description-logo img {
			display: block;
			height: 48px;
			width: auto;
			max-width: 100%;
		}
		.description-bar,
		.description-header {
			padding: 8px 12px;
		}
	}

	/* ── Sections ───────────────────────────────────────────────────────── */

	/* Runs the column's full width. */
	.divider {
		height: 1px;
		margin: 0;
		background: var(--rule);
		flex-shrink: 0;
	}

	.panel-section {
		padding: 16px;
		flex-shrink: 0;
	}

	/* The first section in each tab starts a little below the tab bar's
	   rule. */
	.tab-content > .panel-section:first-child {
		padding-top: 14px;
	}

	.section-heading {
		font-weight: 700;
		font-size: 0.9rem;
		color: var(--ink);
		margin: 0 0 10px;
	}

	/* Same look as the Activity Profile's chart headings ("MONTHLY
	   ACTIVITY" etc.), for the Activity tab's own headings. */
	.section-heading.caps-heading {
		font-family: "Public Sans", sans-serif;
		font-weight: 700;
		font-size: 0.68rem;
		text-transform: uppercase;
		letter-spacing: 0.06em;
		color: var(--oak-green-dark);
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

	/* ── Business composition ───────────────────────────────────────────── */

	/* A full-width rule between charts, matching the Activity charts: the
	   block reaches out over the section's 16px side padding and pads
	   itself back in, with 12px above and below the rule. */
	.business-block + .business-block {
		margin: 12px -16px 0;
		padding: 12px 16px 0;
		border-top: 1px solid var(--rule);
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

	/* The note is positioned against the whole label row (not the icon)
	   and spans exactly its width, so it can never stick out past the
	   panel and cause sideways scrolling. */
	.label-row {
		position: relative;
	}

	.info {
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

	.info-tip {
		position: absolute;
		top: calc(100% + 6px);
		left: 0;
		right: 0;
		z-index: 3;
		box-sizing: border-box;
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
		border-radius: 2px;
		overflow: hidden;
		background: #fff;
	}

	/* Same light green and opacity as the map's catchment-fill layer
	   (EastBayMap.svelte); no outline, matching the map. */
	.catchment-swatch-fill {
		position: absolute;
		inset: 0;
		background: #7fbf8e;
		opacity: 0.25;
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