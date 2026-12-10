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
	//
	// `expandOther`: lets the "Other" row be clicked open to show the
	// categories it combines as indented rows beneath it, largest first.
	// Left unset, it's on only for the "Business Sectors" table.
	let {
		title = "",
		categories = [],
		groupBelow = 0,
		otherLabels = [],
		sortByValue = false,
		expandOther = undefined,
	} = $props();

	const otherCanExpand = $derived(
		expandOther ?? title.trim().toLowerCase() === "business sectors",
	);

	let otherOpen = $state(false);
	const otherId = $props.id();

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
				members: [...members].sort((a, b) => b.value - a.value),
			};
		}

		if (sortByValue) {
			list.sort((a, b) => b.value - a.value);
		}
		return { list, other };
	});

	// Only offer the drop-down when there's something to reveal: a lone
	// category that is itself named "Other" has nothing underneath it.
	const otherExpandable = $derived(
		otherCanExpand &&
			!!rows.other &&
			(rows.other.members.length > 1 ||
				rows.other.members[0].label.trim().toLowerCase() !== "other"),
	);
</script>

<div class="share-block">
	{#if rows.list.length === 0 && !rows.other}
		{#if title}<p class="share-title">{title}</p>{/if}
		<p class="share-empty">No data available.</p>
	{:else}
		<table class="share-table">
			{#if title}
				<caption class="share-title">{title}</caption>
			{/if}
			<tbody>
				{#each rows.list as row (row.label)}
					<tr>
						<th scope="row" class="share-label">{row.label}</th>
						<td class="share-value">{formatShare(row.value)}</td>
					</tr>
				{/each}
				{#if rows.other}
					<tr class:open={otherOpen && otherExpandable}>
						<th scope="row" class="share-label">
							{#if otherExpandable}
								<button
									type="button"
									class="other-toggle"
									aria-expanded={otherOpen}
									aria-controls={otherId}
									onclick={() => (otherOpen = !otherOpen)}
								>
									Other
									<span class="caret" aria-hidden="true"></span>
								</button>
							{:else}
								Other
							{/if}
						</th>
						<td class="share-value">{formatShare(rows.other.value)}</td>
					</tr>
				{/if}
			</tbody>
			{#if otherExpandable}
				<tbody id={otherId} class="other-members" hidden={!otherOpen}>
					{#each rows.other.members as member (member.label)}
						<tr>
							<th scope="row" class="share-label member-label">
								{member.label}
							</th>
							<td class="share-value member-value">
								{formatShare(member.value)}
							</td>
						</tr>
					{/each}
				</tbody>
			{/if}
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

	/* "Other" drop-down: the label becomes a button with a caret that
	   turns when open; its members sit indented beneath it. */
	.other-toggle {
		display: inline-flex;
		align-items: center;
		gap: 6px;
		padding: 0;
		margin: 0;
		border: 0;
		background: none;
		font: inherit;
		color: inherit;
		text-align: left;
		cursor: pointer;
	}

	.other-toggle:hover {
		color: var(--ink, #333);
	}

	.other-toggle:focus-visible {
		outline: 2px solid var(--oak-green-dark, #1e4a2a);
		outline-offset: 2px;
		border-radius: 2px;
	}

	.caret {
		display: inline-block;
		width: 0;
		height: 0;
		border-top: 4px solid transparent;
		border-bottom: 4px solid transparent;
		border-left: 5px solid currentColor;
		transition: transform 0.15s ease;
	}

	.other-toggle[aria-expanded="true"] .caret {
		transform: rotate(90deg);
	}

	/* The open "Other" row keeps its rule so the list reads as attached. */
	.share-table tr.open {
		border-bottom: 1px solid var(--oak-green-tint, #eaf1ec);
	}

	.other-members tr {
		border-bottom: none;
	}

	.member-label,
	.member-value {
		padding-top: 3px;
		padding-bottom: 3px;
		font-size: 0.68rem;
	}

	.member-label {
		padding-left: 12px;
	}

	.member-value {
		font-weight: 600;
		color: var(--brandGray60, #777);
	}

	@media (prefers-reduced-motion: reduce) {
		.caret {
			transition: none;
		}
	}
</style>