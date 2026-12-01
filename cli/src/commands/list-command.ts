import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import type { RegistryServer } from "../clients/types.js";
import { listAllServers } from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";
import { type CategoryOrder, parseCategoryOrder } from "./categories-command.js";

export type ServerSortField = "name" | "category" | "verified";

export interface ListSummary {
	totalCount: number;
	verifiedCount: number;
	noEnvCount: number;
	categoryCount: number;
	categories: Array<{ category: string; count: number }>;
	sources: Record<string, number>;
}

export function escapeListMdCell(value: string): string {
	return value.replaceAll("|", "\\|").replaceAll("\r", "").replaceAll("\n", " ");
}

/**
 * Formats a summary source count map as backtick-quoted Markdown text.
 */
export function formatListSummarySources(sources: Record<string, number>): string {
	return (
		Object.entries(sources)
			.map(([src, count]) => `\`${escapeListMdCell(src)}\` (${count})`)
			.join(", ") || "none"
	);
}

/**
 * Renders registry servers as GFM Markdown table lines.
 */
export function renderServerMarkdownTable(servers: RegistryServer[]): string[] {
	const lines = [
		"| Server | Category | Source | Verified | Env Vars | Description |",
		"|---|---|---|---|---|---|",
	];
	for (const s of servers) {
		const envCount = Object.keys(s.config.env ?? {}).length;
		lines.push(
			`| \`${escapeListMdCell(s.name)}\` | \`${escapeListMdCell(s.category)}\` | \`${escapeListMdCell(s.source)}\` | ${s.verified ? "yes" : "no"} | \`${envCount}\` | ${escapeListMdCell(s.description)} |`,
		);
	}
	lines.push("");
	return lines;
}

/**
 * Computes aggregate counts by verification, environment variables, category, and package source.
 */
export function summarizeServerList(servers: RegistryServer[]): ListSummary {
	const categoryCounts = new Map<string, number>();
	const sourceCounts = new Map<string, number>();
	let verifiedCount = 0;
	let noEnvCount = 0;

	for (const server of servers) {
		if (server.verified) verifiedCount += 1;
		if (Object.keys(server.config.env ?? {}).length === 0) noEnvCount += 1;
		categoryCounts.set(server.category, (categoryCounts.get(server.category) ?? 0) + 1);
		sourceCounts.set(server.source, (sourceCounts.get(server.source) ?? 0) + 1);
	}

	const categories = [...categoryCounts.entries()]
		.sort((a, b) => a[0].localeCompare(b[0]))
		.map(([category, count]) => ({ category, count }));
	const sources: Record<string, number> = {};
	for (const [source, count] of [...sourceCounts.entries()].sort((a, b) =>
		a[0].localeCompare(b[0]),
	)) {
		sources[source] = count;
	}

	return {
		totalCount: servers.length,
		verifiedCount,
		noEnvCount,
		categoryCount: categories.length,
		categories,
		sources,
	};
}

/**
 * Formats filtered registry servers as a GitHub-Flavored Markdown report.
 */
export function formatListMarkdown(
	servers: RegistryServer[],
	options: { summaryOnly?: boolean } = {},
): string {
	const summary = summarizeServerList(servers);
	const sourceText = formatListSummarySources(summary.sources);
	const lines: string[] = [
		"## mcphub Registry Server List",
		"",
		`- **Servers:** \`${summary.totalCount}\` (\`${summary.verifiedCount}\` verified, \`${summary.noEnvCount}\` no-env)`,
		`- **Categories:** \`${summary.categoryCount}\``,
		`- **Sources:** ${sourceText}`,
		"",
	];

	if (options.summaryOnly) {
		return `${lines.join("\n")}\n`;
	}

	if (servers.length === 0) {
		lines.push("_No servers matched the specified filters._", "");
		return `${lines.join("\n")}\n`;
	}

	lines.push(...renderServerMarkdownTable(servers));
	return `${lines.join("\n")}\n`;
}

/**
 * Writes list report output to disk, creating missing parent directories if needed.
 */
export function writeListOutputFile(outputPath: string, content: string): string {
	const targetPath = path.resolve(outputPath);
	fs.mkdirSync(path.dirname(targetPath), { recursive: true });
	const normalized = content.endsWith("\n") ? content : `${content}\n`;
	fs.writeFileSync(targetPath, normalized, "utf-8");
	return targetPath;
}

export interface ListFilterOptions {
	category?: string;
	tag?: string;
	source?: string;
	exclude?: string;
	verified?: boolean;
	noEnv?: boolean;
	limit?: number;
	sort?: ServerSortField;
	order?: CategoryOrder;
}

/**
 * Validates and normalizes `--sort` values for `list` and `search`.
 */
export function parseServerSort(raw?: string): ServerSortField | undefined {
	if (raw === undefined || raw.trim() === "") return undefined;
	const norm = raw.trim().toLowerCase();
	if (norm === "name" || norm === "category" || norm === "verified") {
		return norm;
	}
	throw new Error(`Invalid --sort "${raw}". Expected name, category, or verified.`);
}

/**
 * Returns a sorted copy of registry servers without mutating the caller's array.
 */
export function sortServers(
	servers: RegistryServer[],
	sortBy?: ServerSortField,
	order?: CategoryOrder,
): RegistryServer[] {
	if (!sortBy && !order) return servers;
	const effectiveSort = sortBy ?? "name";
	const asc = order ? order === "asc" : effectiveSort !== "verified";
	return [...servers].sort((a, b) => {
		if (effectiveSort === "verified") {
			if (a.verified !== b.verified) {
				const verCmp = a.verified ? 1 : -1;
				return asc ? verCmp : -verCmp;
			}
			return a.name.localeCompare(b.name);
		}
		if (effectiveSort === "category") {
			const catCmp = a.category.localeCompare(b.category);
			return catCmp !== 0 ? (asc ? catCmp : -catCmp) : a.name.localeCompare(b.name);
		}
		const nameCmp = a.name.localeCompare(b.name);
		return asc ? nameCmp : -nameCmp;
	});
}

/**
 * Parses shared `--limit`, `--sort`, and `--order` options for `list` and `search`.
 */
export function parseListQueryArgs(args: {
	limit?: string;
	sort?: string;
	order?: string;
}): { limit?: number; sort?: ServerSortField; order?: CategoryOrder } {
	return {
		limit: parsePositiveLimit(args.limit),
		sort: parseServerSort(args.sort),
		order: parseCategoryOrder(args.order),
	};
}

/**
 * Parses a positive integer `--limit` argument or returns undefined when omitted.
 */
export function parsePositiveLimit(raw: string | undefined): number | undefined {
	if (raw === undefined || raw.trim() === "") return undefined;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) {
		throw new Error(`Invalid --limit value: ${raw}. Expected a positive integer.`);
	}
	const parsed = Number.parseInt(trimmed, 10);
	if (!Number.isSafeInteger(parsed) || parsed < 1) {
		throw new Error(`Invalid --limit value: ${raw}. Expected a positive integer.`);
	}
	return parsed;
}

/**
 * Resolves citty `--no-env` flag (mri sets `args.env = false` for `--no-*` flags).
 */
export function isNoEnvFlag(args: Record<string, unknown>): boolean {
	return Boolean(args["no-env"] ?? args.noEnv) || args.env === false;
}

/**
 * Splits a comma-separated CLI filter option into trimmed lowercase unique values.
 */
export function parseCsvFilter(raw?: string): string[] {
	if (!raw) return [];
	const seen = new Set<string>();
	const values: string[] = [];
	for (const part of raw.split(",")) {
		const norm = part.trim().toLowerCase();
		if (norm && !seen.has(norm)) {
			seen.add(norm);
			values.push(norm);
		}
	}
	return values;
}

/**
 * Filters registry servers by category, tag, package source, verified status, env requirement, and limit.
 */
export function filterServers(
	servers: RegistryServer[],
	opts: ListFilterOptions,
): RegistryServer[] {
	const category = opts.category?.trim().toLowerCase();
	const tags = parseCsvFilter(opts.tag);
	const sources = parseCsvFilter(opts.source);
	const excluded = new Set(parseCsvFilter(opts.exclude));

	const matched = servers.filter((s) => {
		if (category && s.category.toLowerCase() !== category) return false;
		if (excluded.has(s.name.toLowerCase())) return false;
		if (sources.length > 0 && !sources.includes(s.source.toLowerCase())) return false;
		if (opts.verified && !s.verified) return false;
		if (tags.length > 0 && !(s.tags ?? []).some((t) => tags.includes(t.toLowerCase())))
			return false;
		if (opts.noEnv && Object.keys(s.config.env ?? {}).length > 0) return false;
		return true;
	});

	const sorted = opts.sort || opts.order ? sortServers(matched, opts.sort, opts.order) : matched;

	if (opts.limit !== undefined && opts.limit > 0) {
		return sorted.slice(0, opts.limit);
	}
	return sorted;
}

export const listCommand = defineCommand({
	meta: {
		name: "list",
		description: "List all available MCP servers in the registry",
	},
	args: {
		category: {
			type: "string",
			description: "Filter by category (e.g. database, web, ai)",
			alias: "c",
		},
		tag: {
			type: "string",
			description: "Filter by server tag(s) (comma-separated, case-insensitive)",
			alias: "t",
		},
		source: {
			type: "string",
			description: "Filter by package source(s) (comma-separated, e.g. npm,pypi,docker)",
			alias: "s",
		},
		exclude: {
			type: "string",
			description: "Comma-separated server names to exclude from results",
		},
		verified: {
			type: "boolean",
			description: "Only show verified servers",
			default: false,
		},
		"no-env": {
			type: "boolean",
			description: "Only show servers requiring no environment variables",
			default: false,
		},
		limit: {
			type: "string",
			description: "Maximum number of servers to return",
			alias: "n",
		},
		sort: {
			type: "string",
			description: "Sort results by field (name|category|verified)",
		},
		order: {
			type: "string",
			description: "Sort direction (asc|desc)",
		},
		json: {
			type: "boolean",
			description: "Output raw JSON",
			default: false,
		},
		markdown: {
			type: "boolean",
			description: "Output Markdown server catalog report",
			default: false,
		},
		output: {
			type: "string",
			alias: "o",
			description: "Write --json, --markdown, or summary report payload to a file",
		},
		"summary-only": {
			type: "boolean",
			description: "Output only aggregate server, verification, category, and source counts",
			default: false,
		},
	},
	run({ args }) {
		const asJson = Boolean(args.json);
		const asMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(
			args["summary-only"] ?? (args as Record<string, unknown>).summaryOnly,
		);
		const outputPath =
			typeof args.output === "string" ? args.output.trim() || undefined : undefined;

		if (asJson && asMarkdown) {
			logger.error("Cannot combine --json and --markdown.");
			process.exit(1);
			return;
		}

		const noEnv = isNoEnvFlag(args as Record<string, unknown>);
		let queryOpts: { limit?: number; sort?: ServerSortField; order?: CategoryOrder };
		try {
			queryOpts = parseListQueryArgs({
				limit: args.limit,
				sort: args.sort,
				order: args.order as string | undefined,
			});
		} catch (err) {
			const message = (err as Error).message;
			if (asJson) {
				console.log(JSON.stringify({ error: message }, null, 2));
			} else {
				logger.error(message);
			}
			process.exit(1);
			return;
		}

		const servers = listAllServers();

		const filtered = filterServers(servers, {
			category: args.category,
			tag: args.tag,
			source: args.source,
			exclude: args.exclude,
			verified: Boolean(args.verified),
			noEnv,
			limit: queryOpts.limit,
			sort: queryOpts.sort,
			order: queryOpts.order,
		});

		if (asMarkdown) {
			const md = formatListMarkdown(filtered, { summaryOnly });
			if (outputPath) {
				const written = writeListOutputFile(outputPath, md);
				console.log(
					`\n${pc.green("✓")} Server list Markdown report written to ${pc.cyan(written)}\n`,
				);
			} else {
				process.stdout.write(md);
			}
			return;
		}

		if (asJson) {
			const payload = summaryOnly ? summarizeServerList(filtered) : filtered;
			const jsonText = JSON.stringify(payload, null, 2);
			if (outputPath) {
				writeListOutputFile(outputPath, jsonText);
			}
			console.log(jsonText);
			return;
		}

		if (summaryOnly) {
			const summary = summarizeServerList(filtered);
			const summaryLines = [
				`Available MCP Servers Summary: ${summary.totalCount} server(s) (${summary.verifiedCount} verified, ${summary.noEnvCount} no-env) across ${summary.categoryCount} category(ies)`,
				`Sources: ${
					Object.entries(summary.sources)
						.map(([src, cnt]) => `${src}=${cnt}`)
						.join(", ") || "none"
				}`,
			];
			if (outputPath) {
				const written = writeListOutputFile(outputPath, summaryLines.join("\n"));
				console.log(`\n${pc.green("✓")} Server summary written to ${pc.cyan(written)}\n`);
			} else {
				console.log(`\n${summaryLines[0]}\n${pc.dim(`  ${summaryLines[1]}`)}\n`);
			}
			return;
		}

		if (filtered.length === 0) {
			const emptyMsg =
				args.category || args.tag || args.source || args.exclude || args.verified || noEnv
					? "No servers matched the specified filters."
					: "Registry is empty.";
			if (outputPath) {
				const written = writeListOutputFile(outputPath, emptyMsg);
				console.log(`\n${pc.green("✓")} Server list report written to ${pc.cyan(written)}\n`);
				return;
			}
			logger.warn(emptyMsg);
			return;
		}

		if (queryOpts.sort || queryOpts.order) {
			const sortLabel = queryOpts.sort ?? "name";
			const orderLabel = queryOpts.order ? ` (${queryOpts.order})` : "";
			const plainLines = [
				`Available MCP Servers (${filtered.length} total, sorted by ${sortLabel}${orderLabel})`,
			];
			logger.bold(
				`\n${pc.bold("Available MCP Servers")} (${filtered.length} total, sorted by ${sortLabel}${orderLabel})\n`,
			);
			for (const s of filtered) {
				const verifiedMark = s.verified ? " [verified]" : "";
				plainLines.push(`  ${s.name}${verifiedMark} [${s.category}] - ${s.description}`);
				const verified = s.verified ? pc.green(" ✔") : "  ";
				const name = pc.cyan(s.name.padEnd(26));
				const cat = pc.dim(`[${s.category}]`.padEnd(16));
				console.log(`  ${name}${verified}  ${cat} ${pc.dim(s.description)}`);
			}
			if (outputPath) {
				const written = writeListOutputFile(outputPath, plainLines.join("\n"));
				console.log(`\n${pc.green("✓")} Server list report written to ${pc.cyan(written)}\n`);
				return;
			}
			console.log(
				pc.dim(`\n  ✔ = verified  |  Run ${pc.bold("mcphub info <server>")} for details\n`),
			);
			return;
		}

		// Group by category for display
		const byCategory = new Map<string, typeof filtered>();
		for (const server of filtered) {
			const group = byCategory.get(server.category) ?? [];
			group.push(server);
			byCategory.set(server.category, group);
		}

		const plainLines = [`Available MCP Servers (${filtered.length} total)`];
		logger.bold(`\n${pc.bold("Available MCP Servers")} (${filtered.length} total)\n`);

		for (const [category, list] of [...byCategory.entries()].sort()) {
			plainLines.push(`  ${category}`);
			console.log(pc.bold(pc.yellow(`  ${category}`)));
			for (const s of list) {
				const verifiedMark = s.verified ? " [verified]" : "";
				plainLines.push(`    ${s.name}${verifiedMark} - ${s.description}`);
				const verified = s.verified ? pc.green(" ✔") : "";
				const name = pc.cyan(s.name.padEnd(26));
				console.log(`    ${name}${verified}  ${pc.dim(s.description)}`);
			}
			console.log();
		}

		if (outputPath) {
			const written = writeListOutputFile(outputPath, plainLines.join("\n"));
			console.log(`${pc.green("✓")} Server list report written to ${pc.cyan(written)}\n`);
			return;
		}

		console.log(pc.dim(`  ✔ = verified  |  Run ${pc.bold("mcphub info <server>")} for details\n`));
	},
});
