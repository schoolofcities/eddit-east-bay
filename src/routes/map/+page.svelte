<script>
	import Password from "$lib/Password.svelte";

    import "../../assets/global-styles.css";

    import EastBayMap from "$lib/maps/EastBayMap.svelte";
    import EastBayPanel from "$lib/maps/EastBayPanel.svelte";
    import ActivityProfile from "$lib/activity/ActivityProfile.svelte";

    import { makeInitialLayerState, LAYER_GROUPS } from "../../lib/maps/LayerConfig.js";
    import corridorPolygons from '../../data/OAK_BIDs.geo.json';

    let map = $state(null);
    // No corridor selected when the page first loads.
    let selectedCorridorId = $state(null);
    let layerState = $state(makeInitialLayerState());
    // Which data period the Activity layers and charts show: S3 (2023–25), S1 (2019–22) or both averaged
    let activityWindow = $state("S3");
    // Which panel tab is open. The map uses it for its camera (default view
    // on Activity, the catchment area on the other tabs) and draws the
    // catchment area only on Neighbourhood Profile.
    let activeTab = $state("activity");

    const corridors = corridorPolygons.features
        .map((f) => ({
            id: String(f.properties.FID),
            name: f.properties.BID,
        }))
        .sort((a, b) => a.name.localeCompare(b.name));

    // ── Activity details panel (right of the map) ─────────────────────────
    // On wide screens (over 1200px), the Activity tab's charts (Monthly
    // Activity onward) get their own panel to the right of the map, while
    // the main panel keeps Visitors and the Activity Summary. Only on the
    // Activity tab and only with a corridor selected. At 1200px and below
    // (phones included) everything stays in the main panel as one
    // continuous scroll.
    const WIDE_QUERY = "(min-width: 1201px)";
    let isWide = $state(true);
    $effect(() => {
        const mq = window.matchMedia(WIDE_QUERY);
        isWide = mq.matches;
        const onChange = (e) => (isWide = e.matches);
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
    });

    const showActivityPanel = $derived(
        isWide && activeTab === "activity" && Boolean(selectedCorridorId),
    );

    // The time slice the charts follow, from the Activity layer chosen in the
    // panel (same rule as EastBayPanel's activePeriod).
    const activityGroup = LAYER_GROUPS.find((g) => g.id === "activity");
    const activityPeriod = $derived(
        activityGroup?.items.find((i) => i.id === layerState.activity?.activeId)?.key ?? "all",
    );
</script>

<svelte:head>
    <title>East Bay Business Corridor Map</title>
    <meta
        name="description"
        content="East Bay business corridors project description."
    />
    <meta
        name="viewport"
        content="width=device-width, initial-scale=1, minimum-scale=1"
    />
</svelte:head>

<Password />

<div class="layout">
    <div class="panel-wrap">
        <EastBayPanel
            bind:selectedCorridorId
            bind:layerState
            bind:activityWindow
            bind:activeTab
            splitActivity={isWide}
        />
    </div>

    <div class="map-wrap">
        <EastBayMap
            bind:map
            bind:selectedCorridorId
            {layerState}
            {activityWindow}
            {activeTab}
        />
    </div>

    {#if showActivityPanel}
        <aside class="activity-wrap" aria-label="Activity details">
            <div class="activity-body">
                <ActivityProfile
                    {selectedCorridorId}
                    period={activityPeriod}
                    windowId={activityWindow}
                    part="details"
                />
            </div>
        </aside>
    {/if}
</div>

<style>
    /* Reset: prevent the global body styles from adding scroll or min-width */
    :global(html, body) {
        margin: 0;
        padding: 0;
        overflow: hidden;
        width: 100%;
        height: 100%;
    }

    /* ── Layout ──────────────────────────────────────────────────────────── */

    /*
        Desktop grid: EastBayPanel's header runs across the top row; below
        it, the left column (400px: the panel's tab buttons in row 2, its
        body in row 3), the map, and the activity details panel when it's
        showing (its column collapses to nothing when it isn't). The map
        and activity panel span rows 2-3. .panel-wrap steps aside (display:
        contents) so the panel's pieces sit in this grid directly;
        EastBayPanel places them.
    */
    .layout {
        display: grid;
        grid-template-columns: 400px minmax(0, 1fr) auto;
        grid-template-rows: auto auto minmax(0, 1fr);
        width: 100vw;
        height: 100dvh;
        overflow: hidden;
    }

    .panel-wrap {
        display: contents;
    }

    /* Map: fills the middle column */
    .map-wrap {
        grid-column: 2;
        grid-row: 2 / 4;
        position: relative;
        min-width: 0;
        min-height: 0;
    }

    /* Activity details: same width and look as the main panel, on the
       other side of the map. The map shrinks to make room (it resizes
       itself when its container changes size). */
    .activity-wrap {
        grid-column: 3;
        grid-row: 2 / 4;
        width: 400px;
        min-height: 0;
        display: flex;
        flex-direction: column;
        border-left: 1px solid #000;
        background: #fff;
        overflow: hidden;
        z-index: 10;
        font-family: "Open Sans", OpenSans, sans-serif;
        font-size: 0.8rem;
        color: #444444;
    }

    .activity-body {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
        padding: 16px;
        scrollbar-width: thin;
        scrollbar-color: #d4d4d4 transparent;
    }

    /* ── Mobile: stack vertically ────────────────────────────────────────── */
    /*
		Title and corridor dropdown on top, then the tabs, the map and the
		content (with the project description, which ends with the logo).
		EastBayPanel's pieces sit directly in this column and are ordered
		around the map's order 2 (see EastBayPanel's mobile styles).
	*/
    @media (max-width: 768px) {
        .layout {
            display: flex;
            flex-direction: column;
        }

        .map-wrap {
            flex: none;
            width: 100vw;
            height: 45dvh;
            order: 2;
        }
    }
</style>