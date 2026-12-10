<script module>
	// Layers toggled from buttons at the top left of the map, rather than
	// from the panel's Map Layers list. EastBayPanel imports this to leave
	// them out of its own list.
	export const MAP_TOGGLE_IDS = ["transit-rail", "ref-council-districts"];
</script>

<script>
	import { onMount } from "svelte";
	import maplibregl from "maplibre-gl";
	import "maplibre-gl/dist/maplibre-gl.css";
	import {
		LAYER_GROUPS,
		CORRIDOR_BOUNDARIES,
		CATCHMENT_BOUNDARIES,
		CATCHMENT_STYLE,
		getCatchmentFeature,
	} from "./LayerConfig.js";
	import bartLines from "../../data/transit/BART-lines.geo.json";
	import bartStops from "../../data/transit/BART-stops.geo.json";
	import bartStopsBuffer from "../../data/transit/BART-stops-buffer.geo.json";
	import boundaryMask from "../../data/reference/OAK_boundary_mask.geo.json";
	import cityBoundary from "../../data/reference/OAK_boundary.geo.json";
	import neighbourhoodLabels from "../../data/reference/OAK_neighborhood_labels.geo.json";
	import councilDistricts from "../../data/reference/OAK_council_districts.geo.json";
	import districtMask from "../../data/reference/OAK_district_mask.geo.json";
	
	import corridorsGeo from "../../data/corridors/OAK_CORRIDORS.geo.json";
	import oaklandCensus from "../../data/census/OAK_BG.geo.json";

	import basemapLayers from "$lib/maps/neutral-grey.json";
	import { loadOrigin, originVariant } from "$lib/activity/activityData.js";

	const OAK_GREEN = "#2C683D";

	// Unselected corridors: thin grey outline, no fill.
	const CORRIDOR_OUTLINE = "#8a8a8a";
	// Opacity of the grey outline on corridors that aren't selected or hovered.
	const UNSELECTED_OUTLINE_OPACITY = 0.8;
	const CORRIDOR_FILL = OAK_GREEN;
	// Unselected corridors are drawn with no fill. The fill layer stays (at
	// zero opacity) so clicks and hover still register inside the polygon.
	const UNSELECTED_FILL_OPACITY = 0;

	// Corridor outline widths: normal, and while the pointer is over it.
	const CORRIDOR_LINE_WIDTH = 1;
	const CORRIDOR_LINE_WIDTH_HOVER =2;
	const SELECTED_LINE_WIDTH = 2.5;
	const SELECTED_LINE_WIDTH_HOVER = 3;

	// True for the corridor the pointer is over (set via feature-state).
	const IS_HOVERED = ["boolean", ["feature-state", "hover"], false];
	const OAK_ACCENT = "#EAC555";

	// Below this zoom, corridors are drawn as centroid dots; at or above it,
	// as their full boundary polygons. The two never show at the same time.
	const CORRIDOR_POINT_ZOOM = 13;

	// Centroid dot sizes: normal, hovered, and the selected corridor.
	const CENTROID_RADIUS = 5;
	const CENTROID_RADIUS_HOVER = 7;
	const CENTROID_RADIUS_SELECTED = 7.5;

	// One point per corridor from OAK_CORRIDORS.geo.json. Point features are
	// used as they are; any polygon features are reduced to the area-weighted
	// centroid of their largest ring, so the file works either way.
	function ringArea(ring) {
		let a = 0;
		for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
			a += ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
		}
		return a / 2;
	}

	function ringCentroid(ring) {
		let x = 0;
		let y = 0;
		let a = 0;
		for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
			const f = ring[j][0] * ring[i][1] - ring[i][0] * ring[j][1];
			x += (ring[j][0] + ring[i][0]) * f;
			y += (ring[j][1] + ring[i][1]) * f;
			a += f;
		}
		if (a === 0) return ring[0];
		return [x / (3 * a), y / (3 * a)];
	}

	function featureCentroid(geometry) {
		if (!geometry) return null;
		switch (geometry.type) {
			case "Point":
				return geometry.coordinates;
			case "MultiPoint":
				return geometry.coordinates[0];
			case "Polygon":
				return ringCentroid(geometry.coordinates[0]);
			case "MultiPolygon": {
				let best = null;
				let bestArea = -Infinity;
				for (const poly of geometry.coordinates) {
					const area = Math.abs(ringArea(poly[0]));
					if (area > bestArea) {
						bestArea = area;
						best = poly[0];
					}
				}
				return best ? ringCentroid(best) : null;
			}
			default:
				return null;
		}
	}

	const CORRIDOR_POINTS = {
		type: "FeatureCollection",
		features: corridorsGeo.features
			.map((f) => {
				const coordinates = featureCentroid(f.geometry);
				return coordinates
					? {
							type: "Feature",
							properties: f.properties,
							geometry: { type: "Point", coordinates },
						}
					: null;
			})
			.filter(Boolean),
	};

	let {
		map = $bindable(null),
		selectedCorridorId = $bindable(null),
		layerState = $bindable({}),
		activityWindow = "S3", // S3 | S1 | both: which data period the Activity layers show
		// Which panel tab is open: activity | business | neighbourhood. Sets
		// the camera (see below) and whether the catchment area is drawn.
		activeTab = "activity",
	} = $props();

	// The catchment area is drawn only on the Neighbourhood Profile tab.
	const showCatchment = $derived(activeTab === "neighbourhood");

	// Each on-map toggle, paired with the layer group it belongs to.
	const MAP_TOGGLES = MAP_TOGGLE_IDS.map((id) => {
		const group = LAYER_GROUPS.find((g) => g.items.some((i) => i.id === id));
		const item = group?.items.find((i) => i.id === id);
		return group && item ? { group, item } : null;
	}).filter(Boolean);

	function isToggleOn({ group, item }) {
		return group.exclusive
			? layerState[group.id]?.activeId === item.id
			: (layerState[group.id]?.[item.id] ?? false);
	}

	function toggleMapLayer(toggle) {
		const { group, item } = toggle;
		if (!layerState[group.id]) layerState[group.id] = {};
		if (group.exclusive) {
			layerState[group.id].activeId = isToggleOn(toggle) ? null : item.id;
		} else {
			layerState[group.id][item.id] = !isToggleOn(toggle);
		}
	}

	const MAP_STYLE = {
		version: 8,
		glyphs: "https://schoolofcities.github.io/fonts/fonts/{fontstack}/{range}.pbf",
		sources: {
			openmaptiles: {
				type: "vector",
				url: "https://tiles.openfreemap.org/planet",
			},
		},
		layers: basemapLayers,
	};

	const MAP_CENTER = [-122.20863, 37.79433]; // [lng, lat]
	const MAP_ZOOM = 11;
	const MAP_MIN_ZOOM = 10;
	const MAP_MAX_ZOOM = 16;
	// Panning limit: Oakland plus a margin on every side (about 9 km east–west
	// and 8 km north–south beyond the earlier, tighter bounds).
	const MAP_MAX_BOUNDS = [
		[-122.52, 37.62],
		[-121.92, 38.03],
	];

	let mapContainer;
	let mapLoaded = $state(false);

	onMount(() => {
		map = new maplibregl.Map({
			container: mapContainer,
			style: MAP_STYLE,
			center: MAP_CENTER,
			zoom: MAP_ZOOM,
			minZoom: MAP_MIN_ZOOM,
			maxZoom: MAP_MAX_ZOOM,
			maxBounds: MAP_MAX_BOUNDS,
			pitch: 0,
			maxPitch: 0,
			attributionControl: false,
		});

		map.addControl(
			new maplibregl.NavigationControl({ showCompass: true }),
			"top-right",
		);
		map.addControl(
			new maplibregl.ScaleControl({ unit: "metric", maxWidth: 100 }),
			"bottom-right",
		);
		map.dragRotate.disable();
		map.touchZoomRotate.disableRotation();

		map.on("load", () => {
			mapLoaded = true;
			addBoundaryMask();
			addDemographyLayers();
			addActivityLayers();
			addCityBoundary();
			addNeighbourhoods();
			addCouncilDistricts();
			// addBids();
			addBartLayers();
			addCorridorBoundaries();
			addCatchmentAreas();
			// Neighbourhood names draw above everything else, corridors included.
			map.moveLayer("ref-neighbourhoods-label");
			// Transit (buffer, casing, line, stops, labels) goes on top of
			// everything, in this order, so stations sit above the lines.
			for (const id of [
				"transit-rail-buffer",
				"transit-rail-casing",
				"transit-rail",
				"transit-rail-stops",
				"transit-rail-stops-label",
			]) {
				if (map.getLayer(id)) map.moveLayer(id);
			}
			styleMajorStreetNames();
			// map.getStyle()
			// 	.layers.filter((layer) => layer.id.includes("name"))
			// 	.forEach((layer) => map.moveLayer(layer.id));
			syncLayers();
		});

		// Panning or zooming by hand ends the current fit, so a later resize
		// doesn't pull the map back. (Events from easeTo itself have no
		// originalEvent and are ignored.)
		for (const evt of ["dragstart", "zoomstart", "rotatestart"]) {
			map.on(evt, (e) => {
				if (e.originalEvent) cancelFit();
			});
		}

		const resizeObserver = new ResizeObserver(() => {
			map?.resize();
			scheduleRefit();
		});
		resizeObserver.observe(mapContainer);

		return () => {
			resizeObserver.disconnect();
			clearTimeout(refitTimer);
			map?.remove();
		};
	});

	// Basemap street-name layers (OpenMapTiles "transportation_name") for major
	// roads, restyled to match the neighbourhood labels. They stay at their
	// place in the basemap's layer order. Minor street, path and service-road
	// names are left as they were.
	const MINOR_STREET_NAME = /minor|path|service|track|ferry|rail/i;

	function styleMajorStreetNames() {
		for (const layer of map.getStyle().layers) {
			if (
				layer.type === "symbol" &&
				layer["source-layer"] === "transportation_name" &&
				!MINOR_STREET_NAME.test(layer.id)
			) {
				styleLikeNeighbourhoodLabels(layer.id);
			}
		}
	}

	// Gives a basemap label layer the same text treatment as the neighbourhood
	// names (font, size, uppercase, grey with a white halo). Placement is left
	// alone, so street names still follow their roads.
	const LABEL_LAYOUT = {
		"text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
		"text-size": 9.5,
		"text-transform": "uppercase",
	};
	const LABEL_PAINT = {
		"text-color": "grey",
		"text-halo-color": "#ffffff",
		"text-halo-width": 1,
		"text-halo-blur": 0,
		"text-opacity": 1,
	};

	function styleLikeNeighbourhoodLabels(layerId) {
		// Skip icon-only layers such as highway shields.
		if (!map.getLayoutProperty(layerId, "text-field")) return;
		for (const [prop, value] of Object.entries(LABEL_LAYOUT)) {
			map.setLayoutProperty(layerId, prop, value);
		}
		for (const [prop, value] of Object.entries(LABEL_PAINT)) {
			map.setPaintProperty(layerId, prop, value);
		}
	}

	function addBoundaryMask() {
		if (!map) return;

		map.addSource("oak-boundary-mask", {
			type: "geojson",
			data: boundaryMask,
		});

		map.addLayer({
			id: "oak-boundary-mask-fill",
			type: "fill",
			source: "oak-boundary-mask",
			filter: ["==", ["get", "layer"], "Difference"],
			paint: {
				"fill-color": "#ffffff",
				"fill-opacity": 0,
			},
		});

		map.addLayer({
			id: "oak-boundary-outline",
			type: "line",
			source: "oak-boundary-mask",
			filter: ["==", ["get", "layer"], "OAK_Boundary"],
			paint: {
				"line-color": "grey",
				"line-width": 0,
			},
		});
	}

	// Oakland city limit (../../data/reference/OAK_boundary.geo.json) as a
	// thin black line, shown on every tab. Added right after the Activity
	// fills so it draws on top of them, but below the corridors and labels.
	function addCityBoundary() {
		if (!map) return;

		map.addSource("oak-city-boundary", {
			type: "geojson",
			data: cityBoundary,
		});

		map.addLayer({
			id: "oak-city-boundary-line",
			type: "line",
			source: "oak-city-boundary",
			paint: {
				"line-color": "#000000",
				"line-width": 1,
				"line-opacity": 1,
			},
		});
	}

	function addCorridorBoundaries() {
		if (!map) return;

		map.addSource("corridors", {
			type: "geojson",
			data: CORRIDOR_BOUNDARIES,
			// Lets setFeatureState target a corridor by name (used for hover).
			promoteId: "corridor_name",
		});

		map.addLayer({
			id: "corridor-fill",
			type: "fill",
			source: "corridors",
			minzoom: CORRIDOR_POINT_ZOOM,
			paint: {
				"fill-color": CORRIDOR_FILL,
				"fill-opacity": UNSELECTED_FILL_OPACITY,
			},
		});

		map.addLayer({
			id: "corridor-outline",
			type: "line",
			source: "corridors",
			minzoom: CORRIDOR_POINT_ZOOM,
			paint: {
				"line-color": CORRIDOR_OUTLINE,
				"line-width": [
					"case",
					IS_HOVERED,
					CORRIDOR_LINE_WIDTH_HOVER,
					CORRIDOR_LINE_WIDTH,
				],
				// Thin grey outline; a hovered corridor's is drawn at full strength.
				"line-opacity": ["case", IS_HOVERED, 1, UNSELECTED_OUTLINE_OPACITY],
			},
		});

		// ── Centroids (zoomed-out view) ───────────────────────────────────
		// One dot per corridor from OAK_CORRIDORS.geo.json, drawn only below
		// CORRIDOR_POINT_ZOOM; the polygons above take over from there.
		map.addSource("corridor-centroids", {
			type: "geojson",
			data: CORRIDOR_POINTS,
			promoteId: "corridor_name",
		});

		map.addLayer({
			id: "corridor-centroids",
			type: "circle",
			source: "corridor-centroids",
			maxzoom: CORRIDOR_POINT_ZOOM,
			paint: {
				"circle-color": OAK_GREEN,
				"circle-opacity": 1,
				"circle-radius": [
					"case",
					IS_HOVERED,
					CENTROID_RADIUS_HOVER,
					CENTROID_RADIUS,
				],
				"circle-stroke-color": "#ffffff",
				"circle-stroke-width": 1.5,
			},
		});

		const hoverPopup = new maplibregl.Popup({
			closeButton: false,
			closeOnClick: false,
			offset: 12,
			className: "corridor-hover-popup",
		});

		for (const [layerId, sourceId] of [
			["corridor-fill", "corridors"],
			["corridor-centroids", "corridor-centroids"],
		]) {
			bindCorridorInteractions(layerId, sourceId, hoverPopup);
		}
	}

	// Click-to-select, pointer cursor and (on desktop) the hover name popup
	// for one corridor layer. Used for both the polygons and the centroids,
	// which share a single popup since only one is on screen at a time.
	function bindCorridorInteractions(layerId, sourceId, hoverPopup) {
		map.on("click", layerId, (e) => {
			const feature = e.features?.[0];
			if (feature) selectedCorridorId = feature.properties.corridor_name;
		});

		const supportsHover = window.matchMedia(
			"(hover: hover) and (pointer: fine)",
		).matches;

		if (!supportsHover) {
			map.on("mouseenter", layerId, () => {
				map.getCanvas().style.cursor = "pointer";
			});
			map.on("mouseleave", layerId, () => {
				map.getCanvas().style.cursor = "";
			});
			return;
		}

		// Corridor currently marked hovered in this source, so it can be cleared later.
		let hoveredId = null;
		const setHovered = (id) => {
			if (id === hoveredId) return;
			if (hoveredId !== null) {
				map.setFeatureState(
					{ source: sourceId, id: hoveredId },
					{ hover: false },
				);
			}
			hoveredId = id;
			if (id !== null) {
				map.setFeatureState({ source: sourceId, id }, { hover: true });
			}
		};

		map.on("mousemove", layerId, (e) => {
			map.getCanvas().style.cursor = "pointer";
			const f = e.features[0];
			setHovered(f.id ?? null);
			hoverPopup
				.setLngLat(e.lngLat)
				.setHTML(`<span>${f.properties.corridor_name}</span>`)
				.addTo(map);
		});
		map.on("mouseleave", layerId, () => {
			map.getCanvas().style.cursor = "";
			hoverPopup.remove();
			setHovered(null);
		});
	}

	// Catchment-area polygons (../../data/OAK_catchment_area.geo.json), one per
	// corridor and joined to it by FID. Starts hidden with no filter — the
	// $effect below shows just the selected corridor's own polygon, filtered
	// by FID, once one is selected. Inserted with a beforeId of "corridor-fill"
	// so it sits below the corridor layer regardless of call order.
	function addCatchmentAreas() {
		if (!map) return;

		map.addSource("oak-catchment", {
			type: "geojson",
			data: CATCHMENT_BOUNDARIES,
		});

		map.addLayer(
			{
				id: "catchment-fill",
				type: "fill",
				source: "oak-catchment",
				paint: {
					// Light, semi-transparent green fill; no outline.
					"fill-color": "#7FBF8E",
					"fill-opacity": 0.25,
				},
				layout: { visibility: "none" },
			},
			"corridor-fill",
		);
	}

	// [[west, south], [east, north]] around every coordinate in a feature.
	function getFeatureBounds(feature) {
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;

		const visit = (coords) => {
			if (typeof coords[0] === "number") {
				const [x, y] = coords;
				if (x < minX) minX = x;
				if (x > maxX) maxX = x;
				if (y < minY) minY = y;
				if (y > maxY) maxY = y;
				return;
			}
			for (const c of coords) visit(c);
		};
		visit(feature.geometry.coordinates);

		return [
			[minX, minY],
			[maxX, maxY],
		];
	}

	// Extent of the census block groups (OAK_BG.geo.json) — the polygons the
	// Activity layers are drawn on. Worked out once.
	const CENSUS_BOUNDS = (() => {
		let minX = Infinity;
		let minY = Infinity;
		let maxX = -Infinity;
		let maxY = -Infinity;
		for (const f of oaklandCensus.features) {
			if (!f.geometry) continue;
			const [[w, s], [e, n]] = getFeatureBounds(f);
			if (w < minX) minX = w;
			if (s < minY) minY = s;
			if (e > maxX) maxX = e;
			if (n > maxY) maxY = n;
		}
		return [
			[minX, minY],
			[maxX, maxY],
		];
	})();

	function addBartLayers() {
		if (!map) return;

		// Station-buffer polygons (../../data/BART-stops-buffer.geo.json) — shown
		// as a dashed outline only (no fill), toggled together with the rest of
		// the Rail layer. Added first so it sits below the lines/stops/labels.
		map.addSource("bart-stops-buffer", {
			type: "geojson",
			data: bartStopsBuffer,
		});

		map.addLayer({
			id: "transit-rail-buffer",
			type: "line",
			source: "bart-stops-buffer",
			paint: {
				"line-color": OAK_GREEN,
				"line-width": 1,
				"line-opacity": 0.6,
				"line-dasharray": [2, 2],
			},
			layout: {
				visibility: "none",
			},
		});

		map.addSource("bart-lines", {
			type: "geojson",
			data: bartLines,
		});

		// White casing drawn just under the rail lines so they stand out
		// against the Activity / demography fills.
		map.addLayer({
			id: "transit-rail-casing",
			type: "line",
			source: "bart-lines",
			paint: {
				"line-color": "#ffffff",
				"line-width": 4,
				"line-opacity": 1,
			},
			layout: {
				visibility: "none",
				"line-cap": "round",
				"line-join": "round",
			},
		});

		map.addLayer({
			id: "transit-rail",
			type: "line",
			source: "bart-lines",
			paint: {
				"line-color": OAK_GREEN,
				"line-width": 1.5,
				"line-opacity": 0.8,
			},
			layout: {
				visibility: "none",
			},
		});

		map.addSource("bart-stops", {
			type: "geojson",
			data: bartStops,
		});

		map.addLayer({
			id: "transit-rail-stops",
			type: "circle",
			source: "bart-stops",
			paint: {
				"circle-radius": 3,
				"circle-color": "#fff",
				"circle-stroke-width": 1,
				"circle-stroke-color": OAK_GREEN,
			},
			layout: {
				visibility: "none",
			},
		});

		// Station-name labels, offset above the stop marker.
		map.addLayer({
			id: "transit-rail-stops-label",
			type: "symbol",
			source: "bart-stops",
			minzoom: 11,
			layout: {
				"text-field": ["get", "stop_name"],
				"text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
				"text-size": 11,
				"text-transform": "uppercase",
				"text-anchor": "left",
				"text-offset": [0.6, 0],
				"symbol-placement": "point",
				"text-allow-overlap": false,
				"text-ignore-placement": false,
				visibility: "none",
			},
			paint: {
				"text-color": OAK_GREEN,
				"text-halo-color": "#ffffff",
				"text-halo-width": 1,
				"text-halo-blur": 0,
				"text-opacity": 1,
			},
		});
	}

	const FILL_OPACITY = 0.7;

	function addDemographyLayers() {
		if (!map) return;

		map.addSource("oakland-census", {
			type: "geojson",
			data: oaklandCensus,
			// Lets setFeatureState/removeFeatureState target block groups by id —
			// used by the Activity layers below to attach per-corridor data
			// without re-uploading the geometry. GEOID matches the field actually
			// present on OAK_BG.geo.json.
			promoteId: "GEOID",
		});

		const demographyGroup = LAYER_GROUPS.find((g) => g.id === "demography");

		for (const item of demographyGroup.items) {
			const fillColor = [
				"step",
				["get", item.key],
				item.colors[0],
				...item.breaks.flatMap((b, i) => [b, item.colors[i + 1]]),
			];

			map.addLayer({
				id: item.id,
				type: "fill",
				source: "oakland-census",
				paint: {
					"fill-color": [
						"case",
						["!=", ["get", item.key], null],
						fillColor,
						"#cbcbcb",
					],
					"fill-opacity": FILL_OPACITY,
				},
				layout: {
					visibility: "none",
				},
			});
		}

		// Thin block-group boundary, shown alongside whichever demography
		// fill layer is currently active.
		map.addLayer({
			id: "census-outline",
			type: "line",
			source: "oakland-census",
			paint: {
				"line-color": "darkgrey",
				"line-width": 0,
			},
			layout: {
				visibility: "none",
			},
		});
	}

	// Activity layers share the census polygons used by demography, but the data
	// behind them depends on the selected corridor (and the chosen data period), so
	// it is attached through feature-state, keyed by block group GEOID, instead of
	// being baked into the GeoJSON. Each corridor's file (~35 KB) is loaded only
	// when an Activity layer is switched on (see loadOrigin).
	function activityFillColor(item) {
		const stepColor = [
			"step",
			["feature-state", item.key],
			item.colors[0],
			...item.breaks.flatMap((b, i) => [b, item.colors[i + 1]]),
		];

		// No value for this block group, or a genuine 0% share: both render as the
		// neutral "no visitors from here" gray that demography uses for missing data.
		return [
			"case",
			[
				"any",
				["==", ["feature-state", item.key], null],
				["==", ["feature-state", item.key], 0],
			],
			"#cbcbcb",
			stepColor,
		];
	}

	function addActivityLayers() {
		if (!map) return;

		const activityGroup = LAYER_GROUPS.find((g) => g.id === "activity");
		for (const item of activityGroup.items) {
			map.addLayer({
				id: item.id,
				type: "fill",
				source: "oakland-census",
				paint: {
					"fill-color": activityFillColor(item),
					"fill-opacity": FILL_OPACITY,
				},
				layout: { visibility: "none" },
			});
		}
	}

	// Each call gets a ticket; a slow response for an old selection is ignored
	// if the corridor, window or layer has changed in the meantime.
	let activityTicket = 0;

	async function applyActivityFeatureState(corridorId, windowId, layerActive) {
		if (!map || !map.getSource("oakland-census")) return;
		const ticket = ++activityTicket;

		if (!corridorId || !layerActive) {
			map.removeFeatureState({ source: "oakland-census" });
			return;
		}

		const data = await loadOrigin(corridorId, originVariant(windowId));
		if (ticket !== activityTicket) return;

		map.removeFeatureState({ source: "oakland-census" });
		if (!data) return;
		for (const [bgId, values] of Object.entries(data)) {
			map.setFeatureState({ source: "oakland-census", id: bgId }, values);
		}
	}

	// Neighborhood labels (../../data/OAK_neighborhood_labels.geo.json). Always
	// on as a base reference layer — no outline, just faint name labels that
	// appear once you're zoomed in close enough to read them.
	function addNeighbourhoods() {
		if (!map) return;

		map.addSource("neighbourhoods-labels", {
			type: "geojson",
			data: neighbourhoodLabels,
		});

		map.addLayer({
			id: "ref-neighbourhoods-label",
			type: "symbol",
			source: "neighbourhoods-labels",
			minzoom: 13.5,
			layout: {
				...LABEL_LAYOUT,
				"text-field": ["get", "name"],
				"text-anchor": "center",
				"symbol-placement": "point",
				// Hidden for now; set to "visible" to bring the names back.
				visibility: "none",
			},
			paint: { ...LABEL_PAINT },
		});
	}

	// City Council District boundaries (../../data/OAK_council_districts.geo.json),
	// bound to the "City Council Districts" reference toggle: thin black
	// outline plus the district number, both from the same GeoJSON.
	function addCouncilDistricts() {
		if (!map) return;

		map.addSource("district-mask", {
			type: "geojson",
			data: districtMask,
		});

		map.addLayer({
			id: "ref-council-districts-mask",
			type: "fill",
			source: "district-mask",
			paint: {
				"fill-color": "#ffffff",
				"fill-opacity": 0,
			},
			layout: { visibility: "none" },
		});

		map.addSource("council-districts", {
			type: "geojson",
			data: councilDistricts,
		});

		map.addLayer({
			id: "ref-council-districts",
			type: "line",
			source: "council-districts",
			paint: {
				"line-color": "black",
				"line-width": 1,
				"line-opacity": 1,
			},
			layout: { visibility: "none" },
		});

		// One label per district, at the centroid of its largest ring (same
		// helper the corridor dots use), carrying the polygon's "number".
		map.addSource("council-districts-labels", {
			type: "geojson",
			data: {
				type: "FeatureCollection",
				features: councilDistricts.features
					.map((f) => {
						const coordinates = featureCentroid(f.geometry);
						return coordinates
							? {
									type: "Feature",
									properties: { number: f.properties.number },
									geometry: { type: "Point", coordinates },
								}
							: null;
					})
					.filter(Boolean),
			},
		});

		map.addLayer({
			id: "ref-council-districts-label",
			type: "symbol",
			source: "council-districts-labels",
			minzoom: 10,
			layout: {
				"text-field": ["to-string", ["get", "number"]],
				"text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
				"text-size": 16,
				"text-anchor": "center",
				"text-transform": "uppercase",
				"symbol-placement": "point",
				visibility: "none",
			},
			paint: {
				"text-color": "#636363",
				"text-halo-color": "#ffffff",
				"text-halo-width": 1,
				"text-halo-blur": 0,
				"text-opacity": 1,
			},
		});
	}

	/* Commented out — depends on bids / bidsLabels, which aren't imported yet.
	function addBids() {
		if (!map) return;

		map.addSource("bids", {
			type: "geojson",
			data: bids,
		});

		map.addLayer({
			id: "ref-bids-fill",
			type: "fill",
			source: "bids",
			filter: [
				"in",
				["geometry-type"],
				["literal", ["Polygon", "MultiPolygon"]],
			],
			paint: {
				"fill-color": OAK_ACCENT,
				"fill-opacity": 0.06,
			},
			layout: { visibility: "none" },
		});

		map.addLayer({
			id: "ref-bids",
			type: "line",
			source: "bids",
			filter: [
				"in",
				["geometry-type"],
				["literal", ["Polygon", "MultiPolygon", "LineString", "MultiLineString"]],
			],
			paint: {
				"line-color": OAK_ACCENT,
				"line-width": 1,
				"line-opacity": 1,
			},
			layout: { visibility: "none" },
		});

		map.addSource("bids-labels", {
			type: "geojson",
			data: bidsLabels,
		});

		map.addLayer({
			id: "ref-bids-label",
			type: "symbol",
			source: "bids-labels",
			layout: {
				// Placeholder assumes a "bid_name" property.
				"text-field": ["get", "bid_name"],
				"text-font": ["Open Sans Regular", "Arial Unicode MS Regular"],
				"text-size": 10,
				"text-anchor": "center",
				"text-transform": "uppercase",
				"symbol-placement": "point",
				"text-allow-overlap": false,
				"text-ignore-placement": false,
				visibility: "none",
			},
			paint: {
				"text-color": "#7a5f14",
				"text-halo-color": "#ffffff",
				"text-halo-width": 1,
				"text-halo-blur": 0,
				"text-opacity": 1,
			},
		});
	}
	*/

	function syncLayers() {
		if (!map || !mapLoaded) return;

		for (const group of LAYER_GROUPS) {
			for (const item of group.items) {
				const isVisible = group.exclusive
					? layerState[group.id]?.activeId === item.id
					: (layerState[group.id]?.[item.id] ?? false);

				const visibility = isVisible ? "visible" : "none";

				switch (item.id) {
					// DEMOGRAPHY
					case "pop-count":
					case "pop-density-sqmi":
					case "total-households":
					case "avg-household-size":
					case "median-age":
					case "median-household-income":
					case "per-capita-income":
					case "purchasing-power-index":
					case "purchasing-power-density":
					case "low-income-share":
					case "median-home-value":
					case "median-gross-rent":
					case "renter-share":
					case "total-housing-units":
					case "median-year-built":
					case "drive-alone-share":
					case "active-transit-share":
						if (map.getLayer(item.id)) {
							map.setLayoutProperty(
								item.id,
								"visibility",
								visibility,
							);
						}
						break;

					// ACTIVITY
					case "activity-all":
					case "activity-evenings":
					case "activity-daytime":
					case "activity-weekdays":
					case "activity-weekends":
						// Activity data is per corridor: with no corridor selected
						// there is nothing to show, so draw nothing rather than
						// every block group in the "no data" grey.
						if (map.getLayer(item.id)) {
							map.setLayoutProperty(
								item.id,
								"visibility",
								isVisible && selectedCorridorId ? "visible" : "none",
							);
						}
						break;

					// MOBILITY
					case "transit-rail":
						if (map.getLayer("transit-rail-casing")) {
							map.setLayoutProperty(
								"transit-rail-casing",
								"visibility",
								visibility,
							);
						}
						if (map.getLayer("transit-rail")) {
							map.setLayoutProperty(
								"transit-rail",
								"visibility",
								visibility,
							);
						}
						if (map.getLayer("transit-rail-stops")) {
							map.setLayoutProperty(
								"transit-rail-stops",
								"visibility",
								visibility,
							);
						}
						if (map.getLayer("transit-rail-stops-label")) {
							map.setLayoutProperty(
								"transit-rail-stops-label",
								"visibility",
								visibility,
							);
						}
						if (map.getLayer("transit-rail-buffer")) {
							map.setLayoutProperty(
								"transit-rail-buffer",
								"visibility",
								visibility,
							);
						}
						break;

					case "transit-busses":
						if (map.getLayer("transit-busses")) {
							map.setLayoutProperty(
								"transit-busses",
								"visibility",
								visibility,
							);
						}
						break;

					// REFERENCE
					case "ref-council-districts":
						if (map.getLayer("ref-council-districts")) {
							map.setLayoutProperty(
								"ref-council-districts",
								"visibility",
								visibility,
							);
							map.setLayoutProperty(
								"ref-council-districts-mask",
								"visibility",
								visibility,
							);
							map.setLayoutProperty(
								"ref-council-districts-label",
								"visibility",
								visibility,
							);
						}
						break;

					case "ref-bids":
						if (map.getLayer("ref-bids")) {
							map.setLayoutProperty(
								"ref-bids",
								"visibility",
								visibility,
							);
							map.setLayoutProperty(
								"ref-bids-fill",
								"visibility",
								visibility,
							);
							map.setLayoutProperty(
								"ref-bids-label",
								"visibility",
								visibility,
							);
						}
						break;
				}
			}
		}

		// Outline follows the demography group as a whole, not any single item.
		if (map.getLayer("census-outline")) {
			map.setLayoutProperty(
				"census-outline",
				"visibility",
				layerState.demography?.activeId ? "visible" : "none",
			);
		}
	}

	// Camera follows the open tab and the selected corridor:
	// - Activity: with a corridor selected, ease to fit the census block
	//   groups the activity data is drawn on, so every visitor origin is in
	//   view. With none selected, back out to the default view of Oakland.
	// - Business Composition: ease to fit the selected corridor's own
	//   boundary.
	// - Neighbourhood Profile: ease to fit the selected corridor's
	//   catchment area (falling back to the corridor's own boundary if it
	//   has no catchment polygon).
	// With no corridor selected, the map stays where it is.
	// cameraForBounds works out the center/zoom that fits the extent, and
	// easeTo moves there directly (fitBounds would use a flyTo-style arc).
	//
	// The view being fitted is kept in fitCamera, so that if the map's size
	// changes afterwards (e.g. the Activity tab's right-hand panel opening
	// and narrowing the map), it is worked out again for the new size. This
	// holds until the user pans or zooms the map themselves.
	let fitCamera = null; // () => camera options, or null
	let refitTimer = null;

	function fitTo(computeCamera) {
		fitCamera = computeCamera;
		const camera = computeCamera();
		if (camera) map.easeTo(camera);
	}

	function cancelFit() {
		fitCamera = null;
		clearTimeout(refitTimer);
	}

	// Resizes can come in bursts (a panel sliding open); wait for them to
	// settle, then refit once.
	function scheduleRefit() {
		if (!fitCamera) return;
		clearTimeout(refitTimer);
		refitTimer = setTimeout(() => {
			if (!fitCamera || !map) return;
			const camera = fitCamera();
			if (camera) map.easeTo(camera);
		}, 1);
	}

	$effect(() => {
		if (!mapLoaded || !map) return;

		if (activeTab === "activity") {
			const hasCorridor = Boolean(selectedCorridorId);
			fitTo(() =>
				(hasCorridor
					? map.cameraForBounds(CENSUS_BOUNDS, { padding: 40 })
					: null) ?? { center: MAP_CENTER, zoom: MAP_ZOOM, bearing: 0 },
			);
			return;
		}

		if (!selectedCorridorId) {
			cancelFit();
			return;
		}
		const corridorFeature = CORRIDOR_BOUNDARIES.features.find(
			(f) => f.properties.corridor_name === selectedCorridorId,
		);
		const feature =
			activeTab === "neighbourhood"
				? (getCatchmentFeature(selectedCorridorId) ?? corridorFeature)
				: corridorFeature;
		if (!feature) {
			cancelFit();
			return;
		}

		const bounds = getFeatureBounds(feature);
		fitTo(() =>
			map.cameraForBounds(bounds, {
				padding: 40,
				maxZoom: 16,
			}),
		);
	});

	// Catchment-area underlay only ever shows the selected corridor's own
	// polygon (filtered by FID) — hidden entirely when nothing is selected,
	// or when showCatchment is off (any tab but Neighbourhood Profile).
	$effect(() => {
		if (!mapLoaded) return;
		const feature = showCatchment
			? getCatchmentFeature(selectedCorridorId)
			: null;
		const visibility = feature ? "visible" : "none";
		const filter = feature
			? ["==", ["get", "FID"], feature.properties.FID]
			: null;

		for (const layerId of ["catchment-fill"]) {
			if (map?.getLayer(layerId)) {
				map.setLayoutProperty(layerId, "visibility", visibility);
				map.setFilter(layerId, filter);
			}
		}
	});

	// Outline/highlight the selected corridor's boundary. Unselected corridors
	// have no outline; while a corridor is selected, their fill fades back so
	// the selection stands out.
	$effect(() => {
		if (!mapLoaded) return;
		const selected = selectedCorridorId ?? "";
		const isSelected = ["==", ["get", "corridor_name"], selected];

		// Unselected corridors have no fill, whether or not one is selected.
		const otherFillOpacity = UNSELECTED_FILL_OPACITY;

		// Selected corridor: same green fill as the rest, but more opaque, with a thicker outline.
		const fillColorExpr = ["case", isSelected, OAK_GREEN, CORRIDOR_FILL];
		// Selected corridor's outline uses the same yellow accent as its centroid ring.
		const lineColorExpr = ["case", isSelected, OAK_ACCENT, CORRIDOR_OUTLINE];

		if (map?.getLayer("corridor-fill")) {
			map.setPaintProperty("corridor-fill", "fill-color", fillColorExpr);
			map.setPaintProperty("corridor-fill", "fill-opacity", [
				"case",
				["==", ["get", "corridor_name"], selected],
				0.65,
				otherFillOpacity,
			]);
		}
		if (map?.getLayer("corridor-outline")) {
			map.setPaintProperty("corridor-outline", "line-color", lineColorExpr);
			map.setPaintProperty("corridor-outline", "line-width", [
				"case",
				isSelected,
				["case", IS_HOVERED, SELECTED_LINE_WIDTH_HOVER, SELECTED_LINE_WIDTH],
				["case", IS_HOVERED, CORRIDOR_LINE_WIDTH_HOVER, CORRIDOR_LINE_WIDTH],
			]);
			// Every corridor has a thin grey outline; the selected and hovered
			// ones are drawn at full strength.
			map.setPaintProperty("corridor-outline", "line-opacity", [
				"case",
				isSelected,
				1,
				IS_HOVERED,
				1,
				UNSELECTED_OUTLINE_OPACITY,
			]);
		}
		// Centroids: the selected corridor's dot is larger with an accent ring;
		// all dots stay solid green and fully opaque.
		if (map?.getLayer("corridor-centroids")) {
			map.setPaintProperty("corridor-centroids", "circle-radius", [
				"case",
				isSelected,
				CENTROID_RADIUS_SELECTED,
				IS_HOVERED,
				CENTROID_RADIUS_HOVER,
				CENTROID_RADIUS,
			]);
			map.setPaintProperty("corridor-centroids", "circle-stroke-color", [
				"case",
				isSelected,
				OAK_ACCENT,
				"#ffffff",
			]);
			map.setPaintProperty("corridor-centroids", "circle-stroke-width", [
				"case",
				isSelected,
				2.5,
				1.5,
			]);
		}
	});

	// Refreshes the Activity layers' feature-state whenever the selected corridor
	// or data period changes, or an Activity layer is switched on or off. Nothing
	// is fetched while no Activity layer is showing.
	$effect(() => {
		if (!mapLoaded) return;
		applyActivityFeatureState(
			selectedCorridorId,
			activityWindow,
			Boolean(layerState.activity?.activeId),
		);
	});

	$effect(() => {
		for (const group of LAYER_GROUPS) {
			if (group.exclusive) {
				void layerState[group.id]?.activeId;
			} else {
				for (const item of group.items) {
					void layerState[group.id]?.[item.id];
				}
			}
		}
		// Activity layers also depend on whether a corridor is selected.
		void selectedCorridorId;
		syncLayers();
	});
</script>

<div class="map-wrapper">
	<div bind:this={mapContainer} class="map-container"></div>

	{#if MAP_TOGGLES.length}
		<div class="map-toggles" role="group" aria-label="Reference layers">
			{#each MAP_TOGGLES as toggle (toggle.item.id)}
				<label class="map-toggle">
					<input
						type="checkbox"
						class="sr-only"
						checked={isToggleOn(toggle)}
						onchange={() => toggleMapLayer(toggle)}
					/>
					<span class="toggle-track" class:on={isToggleOn(toggle)}>
						<span class="toggle-thumb"></span>
					</span>
					<span class="toggle-label">{toggle.item.label}</span>
				</label>
			{/each}
		</div>
	{/if}
</div>

<style>
	.map-wrapper {
		position: relative;
		width: 100%;
		height: 100%;
	}

	.map-container {
		width: 100%;
		height: 100%;
	}

	/* A small card of switches, matching the panel's layer toggles: white,
	   light grey border, no shadow. Sits above the map canvas, at the same
	   level as MapLibre's own controls. */
	.map-toggles {
		position: absolute;
		bottom: 10px;
		left: 10px;
		z-index: 2;
		display: flex;
		flex-direction: column;
		gap: 2px;
		padding: 6px 10px;
		background: #fff;
		border: 1px solid #d4d4d4; /* same light grey as the panel's outlines */
		border-radius: 6px;
		max-width: calc(100% - 70px);
	}

	.map-toggle {
		display: flex;
		align-items: center;
		gap: 8px;
		padding: 3px 0;
		cursor: pointer;
		user-select: none;
	}

	/* Visually hidden, but still focusable and read by screen readers. */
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
		background: var(--brandGray);
		flex-shrink: 0;
		transition: background 0.2s;
	}

	.toggle-track.on {
		background: #eac555;
	}

	.map-toggle input:focus-visible + .toggle-track {
		outline: 2px solid #2c683d;
		outline-offset: 2px;
	}

	.toggle-thumb {
		position: absolute;
		left: 2px;
		width: 12px;
		height: 12px;
		border-radius: 50%;
		background: #fff;
		transition: left 0.2s;
		box-shadow: 0 1px 2px rgba(0, 0, 0, 0.2);
	}

	.toggle-track.on .toggle-thumb {
		left: 16px;
	}

	@media (prefers-reduced-motion: reduce) {
		.toggle-track,
		.toggle-thumb {
			transition: none;
		}
	}

	.toggle-label {
		font-family: "Open Sans", OpenSans, sans-serif;
		font-size: 0.72rem;
		color: rgb(30, 60, 80);
		line-height: 1.3;
		white-space: nowrap;
	}

	/* Scale bar sits flush in the bottom-right corner. */
	:global(.maplibregl-ctrl-bottom-right) {
		bottom: 0;
		right: 0;
	}

	/* Corridor hover popup */
	:global(.corridor-hover-popup .maplibregl-popup-content) {
		padding: 5px 10px;
		background: rgba(44, 104, 61, 0.92);
		color: #fff;
		border-radius: 4px;
		font-family: "Open Sans", OpenSans, sans-serif;
		font-size: 0.75rem;
		line-height: 1.3;
		max-width: 220px;
		white-space: normal;
		box-shadow: 0 2px 6px rgba(0, 0, 0, 0.2);
	}
	:global(.corridor-hover-popup .maplibregl-popup-tip) {
		border-top-color: rgba(44, 104, 61, 0.92);
	}
</style>