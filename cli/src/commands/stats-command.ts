import { defineCommand } from "citty";
import pc from "picocolors";
import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType, RegistryBundle, RegistryServer } from "../clients/types.js";
import { listAllBundles, listAllServers } from "../core/registry-loader.js";
import { APP_VERSION } from "../utils/constants.js";
import { logger } from "../utils/logger.js";
import { parseClientFilter } from "./install-command.js";
import { escapeListMdCell, summarizeServerList, writeListOutputFile } from "./list-command.js";

export interface CategoryStatItem {
	category: string;
	total: number;
	verified: number;
	noEnv: number;
}

export interface ClientInstallStatItem {
	client: ClientType;
	displayName: string;
	detected: boolean;
	configuredServers: number;
	registryMatchedServers: number;
}

export interface RegistryStatsSummary {
	version: string;
	totalServers: number;
	verifiedServers: number;
	verifiedPct: number;
	noEnvServers: number;
	noEnvPct: number;
	categoryCount: number;
	bundleCount: number;
	sourceCount: number;
	detectedClientCount: number;
	configuredServerInstances: number;
}

export interface RegistryStatsReport {
	summary: RegistryStatsSummary;
	sources: Record<string, number>;
	categories: CategoryStatItem[];
	bundles: Array<{ name: string; serverCount: number; resolvedCount: number }>;
	clients: ClientInstallStatItem[];
}

function roundPct(count: number, total: number): number {
	if (total <= 0) return 0;
	return Math.round((count / total) * 1000) / 10;
}

/**
 * Computes aggregate MCPHub registry and local AI client statistics.
 */
export function computeHubStats(options?: {
	category?: string;
	clients?: ClientType[];
	servers?: RegistryServer[];
	bundles?: RegistryBundle[];
}): RegistryStatsReport {
	const rawServers = options?.servers ?? listAllServers();
	const rawBundles = options?.bundles ?? listAllBundles();
	const categoryFilter = options?.category?.trim().toLowerCase();

	const servers = categoryFilter
		? rawServers.filter((s) => s.category.toLowerCase() === categoryFilter)
		: rawServers;

	const serverSummary = summarizeServerList(servers);
	const activeNames = new Set(servers.map((s) => s.name));

	const catMap = new Map<string, CategoryStatItem>();
	for (const server of servers) {
		const cat = server.category || "other";
		const existing = catMap.get(cat) ?? { category: cat, total: 0, verified: 0, noEnv: 0 };
		existing.total += 1;
		if (server.verified) existing.verified += 1;
		if (Object.keys(server.config.env ?? {}).length === 0) existing.noEnv += 1;
		catMap.set(cat, existing);
	}

	const categories = [...catMap.values()].sort(
		(a, b) => b.total - a.total || a.category.localeCompare(b.category),
	);

	const bundles = rawBundles
		.map((b) => ({
			name: b.name,
			serverCount: b.servers.length,
			resolvedCount: b.servers.filter((name) => activeNames.has(name)).length,
		}))
		.filter((b) => !categoryFilter || b.resolvedCount > 0)
		.sort((a, b) => a.name.localeCompare(b.name));

	const targetClients = options?.clients?.length ? options.clients : getValidClientTypes();
	let detectedClientCount = 0;
	let configuredServerInstances = 0;

	const clients: ClientInstallStatItem[] = targetClients.map((clientType) => {
		const handler = getClientByType(clientType);
		let detected = false;
		let configuredNames: string[] = [];
		try {
			detected = handler.isInstalled();
			if (detected) {
				configuredNames = Object.keys(handler.listServers());
			}
		} catch {
			configuredNames = [];
		}
		if (detected) detectedClientCount += 1;
		const configuredServers = configuredNames.length;
		const registryMatchedServers = configuredNames.filter((n) => activeNames.has(n)).length;
		configuredServerInstances += configuredServers;

		return {
			client: handler.type,
			displayName: handler.displayName,
			detected,
			configuredServers,
			registryMatchedServers,
		};
	});

	return {
		summary: {
			version: APP_VERSION,
			totalServers: serverSummary.totalCount,
			verifiedServers: serverSummary.verifiedCount,
			verifiedPct: roundPct(serverSummary.verifiedCount, serverSummary.totalCount),
			noEnvServers: serverSummary.noEnvCount,
			noEnvPct: roundPct(serverSummary.noEnvCount, serverSummary.totalCount),
			categoryCount: categories.length,
			bundleCount: bundles.length,
			sourceCount: Object.keys(serverSummary.sources).length,
			detectedClientCount,
			configuredServerInstances,
		},
		sources: serverSummary.sources,
		categories,
		bundles,
		clients,
	};
}

/**
 * Formats a RegistryStatsReport as GitHub-Flavored Markdown.
 */
export function formatStatsMarkdown(
	report: RegistryStatsReport,
	options: { summaryOnly?: boolean } = {},
): string {
	const { summary } = report;
	const lines: string[] = [
		"## MCPHub Registry & Client Stats",
		"",
		`- **CLI Version:** \`${escapeListMdCell(summary.version)}\``,
		`- **Total Servers:** \`${summary.totalServers}\` (\`${summary.verifiedServers}\` verified / ${summary.verifiedPct}%, \`${summary.noEnvServers}\` no-env / ${summary.noEnvPct}%)`,
		`- **Categories:** \`${summary.categoryCount}\``,
		`- **Bundles:** \`${summary.bundleCount}\``,
		`- **Sources:** \`${summary.sourceCount}\``,
		`- **Detected Clients:** \`${summary.detectedClientCount}\` (\`${summary.configuredServerInstances}\` configured server instance(s))`,
		"",
	];

	if (options.summaryOnly) {
		return `${lines.join("\n")}\n`;
	}

	lines.push("### Categories", "");
	if (report.categories.length === 0) {
		lines.push("_No categories matched._", "");
	} else {
		lines.push("| Category | Servers | Verified | No-Env |", "|---|---|---|---|");
		for (const cat of report.categories) {
			lines.push(
				`| \`${escapeListMdCell(cat.category)}\` | \`${cat.total}\` | \`${cat.verified}\` | \`${cat.noEnv}\` |`,
			);
		}
		lines.push("");
	}

	lines.push("### Sources", "");
	const sourceEntries = Object.entries(report.sources);
	if (sourceEntries.length === 0) {
		lines.push("_No package sources matched._", "");
	} else {
		lines.push("| Source | Servers |", "|---|---|");
		for (const [source, count] of sourceEntries) {
			lines.push(`| \`${escapeListMdCell(source)}\` | \`${count}\` |`);
		}
		lines.push("");
	}

	lines.push("### AI Clients", "");
	if (report.clients.length === 0) {
		lines.push("_No clients checked._", "");
	} else {
		lines.push("| Client | Detected | Configured | Registry Matched |", "|---|---|---|---|");
		for (const c of report.clients) {
			lines.push(
				`| \`${escapeListMdCell(c.client)}\` (${escapeListMdCell(c.displayName)}) | ${c.detected ? "yes" : "no"} | \`${c.configuredServers}\` | \`${c.registryMatchedServers}\` |`,
			);
		}
		lines.push("");
	}

	return `${lines.join("\n")}\n`;
}

function formatStatsPlain(report: RegistryStatsReport, summaryOnly: boolean): string {
	const { summary } = report;
	const lines: string[] = [
		`MCPHub Registry & Client Stats (v${summary.version})`,
		`  Servers: ${summary.totalServers} (${summary.verifiedServers} verified / ${summary.verifiedPct}%, ${summary.noEnvServers} no-env / ${summary.noEnvPct}%)`,
		`  Categories: ${summary.categoryCount} | Bundles: ${summary.bundleCount} | Sources: ${summary.sourceCount}`,
		`  AI Clients: ${summary.detectedClientCount}/${report.clients.length} detected (${summary.configuredServerInstances} configured instance(s))`,
	];

	if (summaryOnly) {
		return lines.join("\n");
	}

	const sourceText =
		Object.entries(report.sources)
			.map(([src, cnt]) => `${src}=${cnt}`)
			.join(", ") || "none";
	lines.push(`  Sources breakdown: ${sourceText}`);

	if (report.categories.length > 0) {
		lines.push("", "Top Categories:");
		for (const cat of report.categories) {
			lines.push(
				`  ${cat.category}: ${cat.total} server(s) (${cat.verified} verified, ${cat.noEnv} no-env)`,
			);
		}
	}

	if (report.clients.length > 0) {
		lines.push("", "AI Clients:");
		for (const c of report.clients) {
			const statusLabel = c.detected ? "detected" : "not detected";
			lines.push(
				`  ${c.client}: ${statusLabel}, ${c.configuredServers} configured (${c.registryMatchedServers} matched)`,
			);
		}
	}

	return lines.join("\n");
}

export const statsCommand = defineCommand({
	meta: {
		name: "stats",
		description: "Show registry catalog and local AI client MCP statistics",
	},
	args: {
		category: {
			type: "string",
			alias: "c",
			description: "Filter stats by registry category",
		},
		client: {
			type: "string",
			description: "Comma-separated AI client filter (e.g. cursor,claude-code)",
		},
		json: {
			type: "boolean",
			description: "Output raw JSON statistics report",
			default: false,
		},
		markdown: {
			type: "boolean",
			description: "Output GitHub-Flavored Markdown statistics report",
			default: false,
		},
		output: {
			type: "string",
			alias: "o",
			description: "Write --json, --markdown, or text statistics report to a file",
		},
		"summary-only": {
			type: "boolean",
			description: "Output only aggregate summary statistics",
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

		let targetClients: ClientType[] | undefined;
		try {
			const parsed = parseClientFilter(args.client as string | undefined, getValidClientTypes());
			targetClients = parsed.length > 0 ? parsed : undefined;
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

		const report = computeHubStats({
			category: typeof args.category === "string" ? args.category : undefined,
			clients: targetClients,
		});

		if (asMarkdown) {
			const md = formatStatsMarkdown(report, { summaryOnly });
			if (outputPath) {
				const written = writeListOutputFile(outputPath, md);
				console.log(
					`\n${pc.green("✓")} Hub stats Markdown report written to ${pc.cyan(written)}\n`,
				);
			} else {
				process.stdout.write(md);
			}
			return;
		}

		if (asJson) {
			const payload = summaryOnly ? report.summary : report;
			const jsonText = JSON.stringify(payload, null, 2);
			if (outputPath) {
				writeListOutputFile(outputPath, jsonText);
			}
			console.log(jsonText);
			return;
		}

		const plainText = formatStatsPlain(report, summaryOnly);
		if (outputPath) {
			const written = writeListOutputFile(outputPath, plainText);
			console.log(`\n${pc.green("✓")} Hub stats report written to ${pc.cyan(written)}\n`);
			return;
		}

		console.log(`\n${plainText}\n`);
	},
});
