<script>
	// One business-composition dataset as a simple two-column table:
	// category on the left, its share on the right, one row each — styled
	// like the catchment profile rows. (Still named BusinessBarChart so the
	// panel needs no changes.)
	// `categories` is a list of { label, value }, value in %.
	//
	// `groupBelow`: categories under this % are combined into one "Other"
	// row (0 turns it off). Grouping only happens when at least two
	// categories qualify, so a single small category keeps its own name.
	//
	// `otherLabels`: category names that always go into "Other", whatever
	// their size (matched ignoring case and surrounding spaces). When any of
	// them are present, a lone small category joins them too.
	//
	// `sortByValue`: order rows largest to smallest. "Other" always stays
	// last. Off by default, keeping the data's order.
	let {
		title = "",
		categories = [],
		groupBelow = 0,
		otherLabels = [],
		sortByValue = false,
	} = $props();

	function isMissing(value) {
		return value === null || value === undefined || Number.isNaN(value);
	}

	function formatShare(value) {
		if (isMissing(value)) return "—%";
		return `${value.toLocaleString(undefined, { maximumFractionDigits: 1 })}%`;
	}

	const rows = $derived.by(() => {
		let list = categories
			.filter((c) => !isMissing(c.value) && c.value > 0)
			.map((c) => ({ label: c.label, value: c.value }));

		// A category named "Other" in the data is always folded in as well.
		const named = new Set(
			["other", ...otherLabels].map((l) => l.trim().toLowerCase()),
		);
		const isNamed = (c) => named.has(c.label.trim().toLowerCase());

		const namedOther = list.filter(isNamed);
		const small =
			groupBelow > 0
				? list.filter((c) => !isNamed(c) && c.value < groupBelow)
				: [];
		const members = [
			...namedOther,
			...(small.length >= 2 || namedOther.length > 0 ? small : []),
		];

		// Everything in `members` becomes one "Other" row, added at the end
		// after sorting so it always stays last.
		let other = null;
		if (members.length > 0) {
			list = list.filter((c) => !members.includes(c));
			other = {
				label: "Other",
				value: members.reduce((sum, c) => sum + c.value, 0),
			};
		}

		if (sortByValue) {
			list.sort((a, b) => b.value - a.value);
		}
		if (other) list.push(other);
		return list;
	});
</script>

<div class="share-block">
	{#if rows.length === 0}
		{#if title}<p class="share-title">{title}</p>{/if}
		<p class="share-empty">No data available.</p>
	{:else}
		<table class="share-table">
			{#if title}
				<caption class="share-title">{title}</caption>
			{/if}
			<tbody>
				{#each rows as row (row.label)}
					<tr>
						<th scope="row" class="share-label">{row.label}</th>
						<td class="share-value">{formatShare(row.value)}</td>
					</tr>
				{/each}
			</tbody>
		</table>
	{/if}
</div>

<style>
	/* Matches CatchmentQuintile: grey labels, dark green bold values, pale
	   green row rules (panel tokens, with fallbacks). */
	.share-block {
		margin-bottom: 16px;
	}

	.share-block:last-child {
		margin-bottom: 0;
	}

	.share-title {
		caption-side: top;
		text-align: left;
		font-size: 0.82rem;
		font-weight: 700;
		color: var(--ink, #333);
		margin: 0;
		padding-bottom: 4px;
	}

	.share-empty {
		font-size: 0.75rem;
		color: var(--muted, #777);
		line-height: 1.5;
		margin: 0;
	}

	.share-table {
		width: 100%;
		border-collapse: collapse;
		font-size: 0.73rem;
		line-height: 1.35;
	}

	.share-table tr {
		border-bottom: 1px solid var(--oak-green-tint, #eaf1ec);
	}

	.share-table tr:last-child {
		border-bottom: none;
	}

	.share-label,
	.share-value {
		padding: 6px 0;
		vertical-align: baseline;
	}

	.share-label {
		text-align: left;
		font-weight: 400;
		color: var(--brandGray60, #777);
		padding-right: 10px;
	}

	.share-value {
		text-align: right;
		font-weight: 700;
		color: var(--oak-green-dark, #1e4a2a);
		white-space: nowrap;
	}
</style>