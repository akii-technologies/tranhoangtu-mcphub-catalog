/**
 * bundle-command.ts
 * CLI subcommand: mcphub bundle <list|show|install|export>
 * Manages curated server bundles — grouped collections by use case.
 */

import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType, RegistryBundle, RegistryServer, ServerEntry } from "../clients/types.js";
import { buildInstallPlan, installDirect } from "../core/direct-installer.js";
import { delegateToMcpman, isMcpmanInstalled } from "../core/mcpman-bridge.js";
import {
	findBundle,
	findServer,
	listAllBundles,
	resolveBundleServers,
} from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";
import { type CategoryOrder, parseCategoryOrder } from "./categories-command.js";
import { formatServerEnvBlock, getSortedServerEnvEntries } from "./info-command.js";
import {
	escapeListMdCell,
	parseCsvFilter,
	parsePositiveLimit,
	writeListOutputFile,
} from "./list-command.js";

const VALID_CLIENTS = getValidClientTypes();

export type BundleSortField = "name" | "servers";

/**
 * Parses `--sort` for `mcphub bundle list` (`name` or `servers`).
 */
export function parseBundleSort(raw: string | undefined): BundleSortField {
	if (raw === undefined || raw.trim() === "") return "name";
	const normalized = raw.trim().toLowerCase();
	if (normalized === "name" || normalized === "servers") {
		return normalized;
	}
	throw new Error(`Invalid --sort value: ${raw}. Expected name or servers.`);
}

/**
 * Filters, optionally sorts, and limits curated bundles.
 */
export function filterBundles(
	bundles: RegistryBundle[],
	opts: {
		server?: string;
		category?: string;
		exclude?: string;
		query?: string;
		sort?: BundleSortField;
		order?: CategoryOrder;
		limit?: number;
	},
): RegistryBundle[] {
	const wantServer = opts.server?.trim().toLowerCase();
	const wantCategory = opts.category?.trim().toLowerCase();
	const excluded = new Set(parseCsvFilter(opts.exclude));
	const wantQuery = opts.query?.trim().toLowerCase();
	let items = bundles.filter((b) => {
		if (excluded.has(b.name.toLowerCase())) {
			return false;
		}
		if (wantServer && !b.servers.some((s) => s.toLowerCase() === wantServer)) {
			return false;
		}
		if (wantCategory && (b.category ?? "").toLowerCase() !== wantCategory) {
			return false;
		}
		if (wantQuery) {
			const hay = [b.name, b.description, b.category ?? "", ...b.servers];
			if (!hay.some((field) => field.toLowerCase().includes(wantQuery))) {
				return false;
			}
		}
		return true;
	});
	if (opts.sort !== undefined || opts.order !== undefined) {
		const sortBy = opts.sort ?? "name";
		const asc = opts.order ? opts.order === "asc" : sortBy === "name";
		items = [...items].sort((a, b) => {
			if (sortBy === "servers") {
				const diff = asc
					? a.servers.length - b.servers.length
					: b.servers.length - a.servers.length;
				return diff || a.name.localeCompare(b.name);
			}
			return asc ? a.name.localeCompare(b.name) : b.name.localeCompare(a.name);
		});
	}
	if (opts.limit !== undefined) {
		return items.slice(0, opts.limit);
	}
	return items;
}

/**
 * Builds a portable `.mcp.json` `{ mcpServers }` snippet for all resolved servers in a bundle.
 */
export function buildBundleMcpSnippet(servers: RegistryServer[]): {
	mcpServers: Record<string, ServerEntry>;
} {
	const mcpServers: Record<string, ServerEntry> = {};
	for (const s of servers) {
		mcpServers[s.name] = s.config;
	}
	return { mcpServers };
}

/**
 * Builds a combined `.env` template grouped by server for every server in a bundle that requires env vars.
 */
export function buildBundleEnvTemplate(bundleName: string, servers: RegistryServer[]): string {
	const sections = servers.map((s) => formatServerEnvBlock(s)).filter((block) => block.length > 0);
	if (sections.length === 0) {
		return `# No environment variables required for bundle ${bundleName}\n`;
	}
	return `# .env template for bundle ${bundleName}\n\n${sections.join("\n\n")}\n`;
}

/**
 * Builds structured env-var metadata across all resolved servers in a bundle.
 */
export function collectBundleEnvSummary(servers: RegistryServer[]): {
	keys: string[];
	envByServer: Record<string, Record<string, string>>;
} {
	const keySet = new Set<string>();
	const envByServer: Record<string, Record<string, string>> = {};
	for (const s of servers) {
		const entries = getSortedServerEnvEntries(s);
		if (entries.length === 0) {
			continue;
		}
		const rec: Record<string, string> = {};
		for (const [k, v] of entries) {
			rec[k] = v;
			keySet.add(k);
		}
		envByServer[s.name] = rec;
	}
	return {
		keys: [...keySet].sort((a, b) => a.localeCompare(b)),
		envByServer,
	};
}

/**
 * Formats curated bundles as a GitHub-Flavored Markdown report.
 */
export function formatBundleListMarkdown(
	bundles: RegistryBundle[],
	options: { summaryOnly?: boolean } = {},
): string {
	const totalServerRefs = bundles.reduce((sum, b) => sum + b.servers.length, 0);
	const uniqueServers = new Set(bundles.flatMap((b) => b.servers)).size;
	const lines: string[] = [
		"## MCPHub Curated Bundles",
		"",
		`- **Bundles:** \`${bundles.length}\``,
		`- **Total Server References:** \`${totalServerRefs}\``,
		`- **Unique Servers:** \`${uniqueServers}\``,
		"",
	];

	if (options.summaryOnly) {
		return `${lines.join("\n")}\n`;
	}

	if (bundles.length === 0) {
		lines.push("_No bundles matched the specified filters._", "");
		return `${lines.join("\n")}\n`;
	}

	lines.push(
		"| Bundle | Category | Servers | Included Servers | Description |",
		"|---|---|---|---|---|",
	);
	for (const b of bundles) {
		const categoryCell = escapeListMdCell(b.category ?? "general");
		const serversCell = b.servers.length > 0 ? escapeListMdCell(b.servers.join(", ")) : "—";
		lines.push(
			`| \`${escapeListMdCell(b.name)}\` | \`${categoryCell}\` | \`${b.servers.length}\` | ${serversCell} | ${escapeListMdCell(b.description)} |`,
		);
	}
	lines.push("");
	return `${lines.join("\n")}\n`;
}

const listCmd = defineCommand({
	meta: { name: "list", description: "List all available bundles" },
	args: {
		server: {
			type: "string",
			description: "Only list bundles containing this server",
			alias: "s",
		},
		category: {
			type: "string",
			description: "Filter bundles by category",
			alias: "c",
		},
		exclude: {
			type: "string",
			description: "Comma-separated bundle names to exclude",
		},
		search: {
			type: "string",
			description: "Filter bundles by keyword across name, description, category, or servers",
			alias: "q",
		},
		sort: {
			type: "string",
			description: "Sort bundles by: name or servers (default: name)",
		},
		order: {
			type: "string",
			description: "Sort direction: asc or desc (default: asc for name, desc for servers)",
		},
		limit: {
			type: "string",
			description: "Limit maximum number of bundles displayed",
			alias: "n",
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
		markdown: {
			type: "boolean",
			description: "Output Markdown bundle report",
			default: false,
		},
		output: {
			type: "string",
			alias: "o",
			description: "Write --json, --markdown, or summary report payload to a file",
		},
		"summary-only": {
			type: "boolean",
			description: "Output only aggregate bundle and server counts",
			default: false,
		},
	},
	async run({ args }) {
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

		const structuredError = asJson || (!asMarkdown && summaryOnly);
		let sortField: BundleSortField | undefined;
		let orderField: CategoryOrder | undefined;
		let limitCount: number | undefined;
		try {
			sortField =
				args.sort !== undefined ? parseBundleSort(args.sort as string | undefined) : undefined;
			orderField = parseCategoryOrder(args.order as string | undefined);
			limitCount = parsePositiveLimit(args.limit as string | undefined);
		} catch (err) {
			const msg = (err as Error).message;
			if (structuredError) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		}

		const bundles = filterBundles(listAllBundles(), {
			server: args.server,
			category: args.category,
			exclude: args.exclude,
			query: args.search,
			sort: sortField,
			order: orderField,
			limit: limitCount,
		});
		const totalServerRefs = bundles.reduce((sum, b) => sum + b.servers.length, 0);
		const uniqueServers = new Set(bundles.flatMap((b) => b.servers)).size;

		if (asMarkdown) {
			const md = formatBundleListMarkdown(bundles, { summaryOnly });
			if (outputPath) {
				const written = writeListOutputFile(outputPath, md);
				console.log(`\n${pc.green("✓")} Bundle Markdown report written to ${pc.cyan(written)}\n`);
			} else {
				process.stdout.write(md);
			}
			return;
		}

		if (asJson || summaryOnly) {
			const payload = summaryOnly
				? {
						total: bundles.length,
						totalServerRefs,
						uniqueServers,
					}
				: {
						total: bundles.length,
						bundles,
					};
			const jsonText = JSON.stringify(payload, null, 2);
			if (outputPath) {
				const written = writeListOutputFile(outputPath, jsonText);
				if (!asJson) {
					console.log(`\n${pc.green("✓")} Bundle summary report written to ${pc.cyan(written)}\n`);
				} else {
					console.log(jsonText);
				}
			} else {
				console.log(jsonText);
			}
			return;
		}

		if (outputPath) {
			const written = writeListOutputFile(outputPath, formatBundleListMarkdown(bundles));
			console.log(`\n${pc.green("✓")} Bundle Markdown report written to ${pc.cyan(written)}\n`);
			return;
		}
		if (bundles.length === 0) {
			console.log(
				pc.dim(
					args.server || args.category || args.exclude || args.search
						? "  No bundles matched the specified filters."
						: "  No bundles available.",
				),
			);
			return;
		}

		console.log(`\n${pc.bold("Available Bundles")} (${bundles.length})\n`);
		for (const b of bundles) {
			console.log(`  ${pc.bold(pc.cyan(b.name))}  ${pc.dim(`(${b.servers.length} servers)`)}`);
			console.log(`    ${b.description}`);
		}
		console.log();
	},
});

const showCmd = defineCommand({
	meta: { name: "show", description: "Show bundle contents" },
	args: {
		name: {
			type: "positional",
			description: "Bundle name",
			required: true,
		},
		"mcp-config": {
			type: "boolean",
			description: "Output ready-to-paste .mcp.json snippet for all resolved servers",
			default: false,
		},
		"env-template": {
			type: "boolean",
			description:
				"Output combined .env template for bundle servers requiring environment variables",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
	},
	async run({ args }) {
		const asMcpConfig = Boolean(args["mcp-config"] ?? (args as Record<string, unknown>).mcpConfig);
		const asEnvTemplate = Boolean(
			args["env-template"] ?? (args as Record<string, unknown>).envTemplate,
		);
		const bundle = findBundle(args.name);
		if (!bundle) {
			if (args.json || asMcpConfig) {
				console.log(
					JSON.stringify({ error: `Bundle "${args.name}" not found.`, bundle: args.name }, null, 2),
				);
			} else {
				console.error(`${pc.red("✗")} Bundle "${args.name}" not found.`);
				console.log(pc.dim("  Run 'mcphub bundle list' to see available bundles."));
			}
			process.exit(1);
		}

		const servers = resolveBundleServers(bundle);
		if (asMcpConfig) {
			console.log(JSON.stringify(buildBundleMcpSnippet(servers), null, 2));
			return;
		}
		if (asEnvTemplate) {
			const template = buildBundleEnvTemplate(bundle.name, servers);
			if (args.json) {
				const { keys, envByServer } = collectBundleEnvSummary(servers);
				console.log(
					JSON.stringify(
						{
							bundle: bundle.name,
							keys,
							envByServer,
							template,
						},
						null,
						2,
					),
				);
			} else {
				process.stdout.write(template);
			}
			return;
		}
		if (args.json) {
			const resolvedNames = new Set(servers.map((s) => s.name));
			console.log(
				JSON.stringify(
					{
						...bundle,
						resolvedServers: servers,
						unresolvedServers: bundle.servers.filter((id) => !resolvedNames.has(id)),
					},
					null,
					2,
				),
			);
			return;
		}

		console.log(`\n${pc.bold(pc.cyan(bundle.name))} — ${bundle.description}\n`);
		console.log(`  ${pc.bold("Servers")} (${servers.length}):\n`);

		for (const s of servers) {
			const verified = s.verified ? pc.green(" ✔") : "";
			console.log(`    ${pc.cyan(s.name)}${verified}  ${pc.dim(s.description)}`);
		}

		// Show required env vars
		const envVars = new Map<string, string[]>();
		for (const s of servers) {
			const env = s.config.env ?? {};
			for (const key of Object.keys(env)) {
				if (!envVars.has(key)) envVars.set(key, []);
				envVars.get(key)?.push(s.name);
			}
		}
		if (envVars.size > 0) {
			console.log(`\n  ${pc.bold("Required Environment Variables")}:\n`);
			for (const [key, usedBy] of envVars) {
				console.log(`    ${pc.yellow(key)}  ${pc.dim(`(${usedBy.join(", ")})`)}`);
			}
		}

		console.log(`\n  ${pc.dim("Run:")} mcphub bundle install ${bundle.name}\n`);
	},
});

const installCmd = defineCommand({
	meta: { name: "install", description: "Install all servers in a bundle" },
	args: {
		name: {
			type: "positional",
			description: "Bundle name",
			required: true,
		},
		client: {
			type: "string",
			description: `Target client (${VALID_CLIENTS.join(", ")})`,
		},
		exclude: {
			type: "string",
			description: "Comma-separated server names to skip",
		},
		"dry-run": {
			type: "boolean",
			description: "Preview planned config changes without writing files",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
	},
	async run({ args }) {
		const targetClient = args.client as ClientType | undefined;
		const isDryRun = Boolean(args["dry-run"] ?? (args as Record<string, unknown>).dryRun);
		const asJson = Boolean(args.json);

		if (targetClient && !VALID_CLIENTS.includes(targetClient)) {
			const msg = `Unknown client "${targetClient}". Valid options: ${VALID_CLIENTS.join(", ")}`;
			if (asJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				console.error(`${pc.red("✗")} ${msg}`);
			}
			process.exit(1);
		}

		const bundle = findBundle(args.name);
		if (!bundle) {
			const msg = `Bundle "${args.name}" not found.`;
			if (asJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				console.error(`${pc.red("✗")} ${msg}`);
			}
			process.exit(1);
		}

		const excludeSet = new Set(
			args.exclude ? (args.exclude as string).split(",").map((s) => s.trim()) : [],
		);

		const serverNames = bundle.servers.filter((s) => !excludeSet.has(s));

		if (isDryRun) {
			const plans = serverNames.map((name) => {
				const server = findServer(name);
				if (!server) {
					return { name, found: false as const, error: "Not found in registry" };
				}
				return {
					name,
					found: true as const,
					...buildInstallPlan(name, server.config, targetClient),
				};
			});
			if (asJson) {
				console.log(
					JSON.stringify(
						{
							dryRun: true,
							bundle: bundle.name,
							servers: plans,
						},
						null,
						2,
					),
				);
				return;
			}

			console.log(
				`\n${pc.bold("[dry-run] Planned bundle install:")} ${pc.cyan(bundle.name)} (${serverNames.length} servers)\n`,
			);
			for (const p of plans) {
				if (!p.found) {
					console.log(`  ${pc.red("✗")} ${p.name}: ${pc.dim(p.error ?? "not found")}`);
					continue;
				}
				const targets =
					p.targetClients.length > 0
						? p.targetClients.map((t) => `${t.clientType}:${t.action}`).join(", ")
						: "no detected clients";
				console.log(`  ${pc.cyan(p.name)} → ${targets}`);
			}
			console.log(pc.dim("\n  No config files were modified.\n"));
			return;
		}

		if (!asJson) {
			console.log(
				`\n${pc.bold("Installing bundle:")} ${pc.cyan(bundle.name)} (${serverNames.length} servers)\n`,
			);
		}

		const results: { name: string; ok: boolean; error?: string }[] = [];

		for (const name of serverNames) {
			const server = findServer(name);
			if (!server) {
				results.push({ name, ok: false, error: "Not found in registry" });
				continue;
			}

			if (!asJson) {
				process.stdout.write(`  Installing ${pc.cyan(name)}... `);
			}
			try {
				// Try mcpman first unless a specific client is targeted or JSON output is requested
				const useMcpman = !targetClient && !asJson && isMcpmanInstalled();
				let ok = false;
				if (useMcpman) {
					ok = delegateToMcpman(server.package);
				}
				if (!useMcpman || !ok) {
					const installResults = installDirect(name, server.config, targetClient);
					ok = installResults.length > 0 && installResults.some((r) => r.success);
				}
				if (ok) {
					if (!asJson) console.log(pc.green("✓"));
					results.push({ name, ok: true });
				} else {
					if (!asJson) console.log(pc.red("✗"));
					results.push({ name, ok: false, error: "No clients installed or install failed" });
				}
			} catch (err) {
				if (!asJson) console.log(pc.red("✗"));
				results.push({ name, ok: false, error: String(err) });
			}
		}

		if (asJson) {
			console.log(
				JSON.stringify(
					{
						dryRun: false,
						bundle: bundle.name,
						passed: results.filter((r) => r.ok).length,
						failed: results.filter((r) => !r.ok).length,
						results,
					},
					null,
					2,
				),
			);
			return;
		}

		// Summary
		const passed = results.filter((r) => r.ok).length;
		const failed = results.filter((r) => !r.ok).length;
		console.log();
		console.log(
			`  ${pc.green(`${passed} installed`)}${failed > 0 ? `, ${pc.red(`${failed} failed`)}` : ""}`,
		);
		if (failed > 0) {
			for (const r of results.filter((r) => !r.ok)) {
				console.log(`    ${pc.red("✗")} ${r.name}: ${pc.dim(r.error ?? "unknown")}`);
			}
		}
		console.log();
	},
});

export interface ExportedBundleConfig {
	bundle: string;
	description: string;
	mcpServers: Record<string, ServerEntry>;
	unresolvedServers: string[];
}

/**
 * Resolves a curated bundle into an `mcpServers` map suitable for AI client configs.
 */
export function exportBundleConfig(
	bundleName: string,
	exclude: string[] = [],
	include: string[] = [],
): ExportedBundleConfig | null {
	const bundle = findBundle(bundleName);
	if (!bundle) return null;

	const excludeSet = new Set(exclude.map((s) => s.trim()).filter(Boolean));
	const includeSet = new Set(include.map((s) => s.trim()).filter(Boolean));
	const mcpServers: Record<string, ServerEntry> = {};
	const unresolvedServers: string[] = [];

	for (const serverName of bundle.servers) {
		if (includeSet.size > 0 && !includeSet.has(serverName)) continue;
		if (excludeSet.has(serverName)) continue;
		const server = findServer(serverName);
		if (!server) {
			unresolvedServers.push(serverName);
			continue;
		}
		mcpServers[server.name] = server.config;
	}

	return {
		bundle: bundle.name,
		description: bundle.description,
		mcpServers,
		unresolvedServers,
	};
}

const exportCmd = defineCommand({
	meta: {
		name: "export",
		description: "Export a bundle's server definitions as portable mcpServers JSON",
	},
	args: {
		name: {
			type: "positional",
			description: "Bundle name",
			required: true,
		},
		output: {
			type: "string",
			description: "Write exported mcpServers JSON to a file instead of stdout",
			alias: "o",
		},
		include: {
			type: "string",
			description: "Comma-separated server names to include exclusively",
		},
		exclude: {
			type: "string",
			description: "Comma-separated server names to omit from export",
		},
		json: {
			type: "boolean",
			description: "Output JSON summary when writing to --output",
			default: false,
		},
	},
	async run({ args }) {
		const includeList = args.include ? (args.include as string).split(",") : [];
		const excludeList = args.exclude ? (args.exclude as string).split(",") : [];
		const exported = exportBundleConfig(args.name, excludeList, includeList);
		if (!exported) {
			const msg = `Bundle "${args.name}" not found.`;
			if (args.json) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				console.error(`${pc.red("✗")} ${msg}`);
				console.log(pc.dim("  Run 'mcphub bundle list' to see available bundles."));
			}
			process.exit(1);
		}

		const payload = `${JSON.stringify({ mcpServers: exported.mcpServers }, null, 2)}\n`;
		if (args.output) {
			const targetPath = path.resolve(args.output);
			fs.mkdirSync(path.dirname(targetPath), { recursive: true });
			fs.writeFileSync(targetPath, payload, "utf-8");
			if (args.json) {
				console.log(
					JSON.stringify(
						{
							bundle: exported.bundle,
							output: targetPath,
							servers: Object.keys(exported.mcpServers),
							unresolvedServers: exported.unresolvedServers,
						},
						null,
						2,
					),
				);
			} else {
				console.log(
					`${pc.green("✓")} Exported bundle ${pc.cyan(exported.bundle)} (${Object.keys(exported.mcpServers).length} server(s)) to ${pc.bold(targetPath)}`,
				);
			}
			return;
		}

		process.stdout.write(payload);
	},
});

export const bundleCommand = defineCommand({
	meta: {
		name: "bundle",
		description: "Manage curated server bundles",
	},
	subCommands: {
		list: listCmd,
		show: showCmd,
		install: installCmd,
		export: exportCmd,
	},
});
