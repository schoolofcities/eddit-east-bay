<script>
	import Password from "$lib/Password.svelte";

    import "../../assets/global-styles.css";

    import EastBayMap from "$lib/maps/EastBayMap.svelte";
    import EastBayPanel from "$lib/maps/EastBayPanel.svelte";

    import { makeInitialLayerState } from "../../lib/maps/LayerConfig.js";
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
        <EastBayPanel bind:selectedCorridorId bind:layerState bind:activityWindow bind:activeTab />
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

    .layout {
        display: flex;
        flex-direction: row;
        width: 100vw;
        height: 100dvh;
        overflow: hidden;
    }

    .panel-wrap {
        width: 400px;
        height: 100%;
        flex-shrink: 0;
        border-right: 1px solid #000;
        overflow: hidden;
        z-index: 10;
    }

    /* Map: fills remaining space */
    .map-wrap {
        flex: 1;
        height: 100%;
        position: relative;
        min-width: 0; /* prevent flex blowout */
    }

    /* ── Mobile: stack vertically ────────────────────────────────────────── */
    /*
		Header (with the corridor dropdown) on top, then the map, then the
		rest of the panel (tabs, content, project description, footer).
		.panel-wrap steps aside (display: contents) so EastBayPanel's header,
		body and footer sit directly in this column; EastBayPanel gives them
		order 0, 2 and 3 around the map's order 1.
	*/
    @media (max-width: 768px) {
        .layout {
            flex-direction: column;
        }

        .panel-wrap {
            display: contents;
        }

        .map-wrap {
            flex: none;
            width: 100vw;
            height: 45dvh;
            order: 1;
        }
    }
</style>