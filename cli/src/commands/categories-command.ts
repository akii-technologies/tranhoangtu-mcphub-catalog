import { defineCommand } from "citty";
import pc from "picocolors";
import type { RegistryServer } from "../clients/types.js";
import { listAllServers } from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";
import { isNoEnvFlag, parseCsvFilter, parsePositiveLimit } from "./list-command.js";

export type CategorySortField = "name" | "count" | "verified";
export type CategoryOrder = "asc" | "desc";

export interface CategorySummary {
	category: string;
	total: number;
	verified: number;
	servers: string[];
}

export interface CategoryFilterOptions {
	query?: string;
	sort?: CategorySortField;
	order?: CategoryOrder;
	limit?: number;
	minCount?: number;
	excludeCategory?: string;
}

/**
 * Parses `--min-count` as a positive integer or returns undefined when omitted.
 */
export function parseMinCount(raw: string | undefined): number | undefined {
	try {
		return parsePositiveLimit(raw);
	} catch {
		throw new Error(`Invalid --min-count value: ${raw}. Expected a positive integer.`);
	}
}

/**
 * Parses `--sort` for `mcphub categories` (`name`, `count`, or `verified`).
 */
export function parseCategorySort(raw: string | undefined): CategorySortField {
	if (raw === undefined || raw.trim() === "") return "name";
	const normalized = raw.trim().toLowerCase();
	if (normalized === "name" || normalized === "count" || normalized === "verified") {
		return normalized;
	}
	throw new Error(`Invalid --sort value: ${raw}. Expected name, count, or verified.`);
}

/**
 * Parses `--order` for `mcphub categories` (`asc` or `desc`).
 */
export function parseCategoryOrder(raw: string | undefined): CategoryOrder | undefined {
	if (raw === undefined || raw.trim() === "") return undefined;
	const normalized = raw.trim().toLowerCase();
	if (normalized === "asc" || normalized === "desc") {
		return normalized;
	}
	throw new Error(`Invalid --order value: ${raw}. Expected asc or desc.`);
}

/**
 * Filters and sorts category summaries by search query, sort field, and limit.
 */
export function filterAndSortCategories(
	categories: CategorySummary[],
	opts: CategoryFilterOptions = {},
): CategorySummary[] {
	const excluded = new Set(parseCsvFilter(opts.excludeCategory));
	const query = opts.query?.trim().toLowerCase();
	let items = categories.filter((c) => {
		if (excluded.size > 0 && excluded.has(c.category.toLowerCase())) {
			return false;
		}
		if (opts.minCount !== undefined && c.total < opts.minCount) {
			return false;
		}
		if (
			query &&
			!c.category.toLowerCase().includes(query) &&
			!c.servers.some((s) => s.toLowerCase().includes(query))
		) {
			return false;
		}
		return true;
	});

	const sortBy = opts.sort ?? "name";
	const asc = opts.order ? opts.order === "asc" : sortBy === "name";
	items = [...items].sort((a, b) => {
		if (sortBy === "count") {
			const diff = asc ? a.total - b.total : b.total - a.total;
			return diff || a.category.localeCompare(b.category);
		}
		if (sortBy === "verified") {
			const verDiff = asc ? a.verified - b.verified : b.verified - a.verified;
			const totalDiff = asc ? a.total - b.total : b.total - a.total;
			return verDiff || totalDiff || a.category.localeCompare(b.category);
		}
		return asc ? a.category.localeCompare(b.category) : b.category.localeCompare(a.category);
	});

	if (opts.limit !== undefined) {
		return items.slice(0, opts.limit);
	}
	return items;
}

/**
 * Aggregates server counts and names grouped by registry category.
 */
export function summarizeCategories(servers: RegistryServer[]): CategorySummary[] {
	const groups = new Map<string, RegistryServer[]>();
	for (const s of servers) {
		const cat = s.category || "other";
		const list = groups.get(cat);
		if (list) list.push(s);
		else groups.set(cat, [s]);
	}

	return Array.from(groups.entries())
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([category, items]) => ({
			category,
			total: items.length,
			verified: items.filter((s) => s.verified).length,
			servers: items.map((s) => s.name).sort((a, b) => a.localeCompare(b)),
		}));
}

export const categoriesCommand = defineCommand({
	meta: {
		name: "categories",
		description: "Summarize MCP server counts across registry categories",
	},
	args: {
		verified: {
			type: "boolean",
			description: "Count only verified servers",
			default: false,
		},
		"no-env": {
			type: "boolean",
			description: "Count only servers with no required environment variables",
			default: false,
		},
		search: {
			type: "string",
			description: "Filter categories by category or server name substring",
			alias: "q",
		},
		sort: {
			type: "string",
			description: "Sort categories by: name, count, verified (default: name)",
		},
		order: {
			type: "string",
			description: "Sort direction: asc or desc (default: asc for name, desc for count/verified)",
		},
		limit: {
			type: "string",
			description: "Limit maximum number of categories displayed",
			alias: "n",
		},
		"min-count": {
			type: "string",
			description: "Include only categories with at least N servers",
		},
		exclude: {
			type: "string",
			description: "Comma-separated category names to exclude",
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
	},
	run({ args }) {
		let sortField: CategorySortField;
		let orderField: CategoryOrder | undefined;
		let limitCount: number | undefined;
		let minCount: number | undefined;
		try {
			sortField = parseCategorySort(args.sort as string | undefined);
			orderField = parseCategoryOrder(args.order as string | undefined);
			limitCount = parsePositiveLimit(args.limit as string | undefined);
			minCount = parseMinCount(args["min-count"] as string | undefined);
		} catch (err) {
			const msg = (err as Error).message;
			if (args.json) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		}

		const noEnvOnly = isNoEnvFlag(args as Record<string, unknown>);
		let scoped = listAllServers();
		if (args.verified) {
			scoped = scoped.filter((s) => s.verified);
		}
		if (noEnvOnly) {
			scoped = scoped.filter((s) => Object.keys(s.config.env ?? {}).length === 0);
		}

		const query = (args.search as string | undefined) || undefined;
		const categories = filterAndSortCategories(summarizeCategories(scoped), {
			query,
			sort: sortField,
			order: orderField,
			limit: limitCount,
			minCount,
			excludeCategory: args.exclude as string | undefined,
		});
		const matchedServers = categories.reduce((sum, c) => sum + c.total, 0);

		if (args.json) {
			console.log(
				JSON.stringify(
					{
						totalCategories: categories.length,
						totalServers: matchedServers,
						categories,
					},
					null,
					2,
				),
			);
			return;
		}

		console.log(
			`\n${pc.bold("Registry Categories")} (${categories.length} categories, ${matchedServers} servers)\n`,
		);
		for (const c of categories) {
			const verBadge = pc.green(`${c.verified} verified`);
			console.log(
				`  ${pc.bold(pc.cyan(c.category.padEnd(18)))} ${String(c.total).padStart(2)} servers (${verBadge})  ${pc.dim(c.servers.slice(0, 5).join(", ") + (c.servers.length > 5 ? ", …" : ""))}`,
			);
		}
		console.log();
	},
});
