import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { parseServerFilter } from "../core/client-differ.js";
import { logger } from "../utils/logger.js";
import { parseExportServerList } from "./export-command.js";
import { parseClientFilter } from "./install-command.js";

export interface ClientStatusEntry {
	client: ClientType;
	displayName: string;
	detected: boolean;
	servers: string[];
}

export interface InspectClientStatusOptions {
	onlyDetected?: boolean;
	onlyConfigured?: boolean;
	server?: string;
	excludeServers?: string[];
}

export function hasStatusFailure(entries: ClientStatusEntry[], requireServer?: string): boolean {
	if (parseServerFilter(requireServer)) {
		return entries.length === 0;
	}
	return !entries.some((entry) => entry.detected);
}

/**
 * Inspects installed AI clients and returns configured MCP server names per client.
 */
export function inspectClientStatus(
	targetClient?: ClientType | ClientType[],
	options: InspectClientStatusOptions = {},
): ClientStatusEntry[] {
	const types = Array.isArray(targetClient)
		? targetClient.length > 0
			? targetClient
			: getValidClientTypes()
		: targetClient
			? [targetClient]
			: getValidClientTypes();
	const serverFilters = parseServerFilter(options.server);
	const excludeSet =
		options.excludeServers && options.excludeServers.length > 0
			? new Set(options.excludeServers)
			: undefined;
	const entries = types.map((clientType) => {
		const handler = getClientByType(clientType);
		const detected = handler.isInstalled();
		const allServers = detected ? Object.keys(handler.listServers()).sort() : [];
		const allowedServers = excludeSet
			? allServers.filter((name) => !excludeSet.has(name))
			: allServers;
		const servers = serverFilters
			? allowedServers.filter((name) => serverFilters.includes(name))
			: allowedServers;
		return {
			client: handler.type,
			displayName: handler.displayName,
			detected,
			servers,
			_hadServers: allServers.length > 0,
		};
	});

	return entries
		.filter((entry) => {
			if (options.onlyDetected && !entry.detected) return false;
			if (options.onlyConfigured && entry.servers.length === 0) return false;
			if (excludeSet && entry._hadServers && entry.servers.length === 0) return false;
			if (serverFilters && entry.servers.length === 0) return false;
			return true;
		})
		.map(({ _hadServers: _, ...rest }) => rest);
}

export interface StatusSummary {
	checkedClients: number;
	detectedClients: number;
	configuredClients: number;
	totalServers: number;
}

/**
 * Summarizes detected clients, configured clients, and total configured servers.
 */
export function summarizeClientStatus(entries: ClientStatusEntry[]): StatusSummary {
	let detectedClients = 0;
	let configuredClients = 0;
	let totalServers = 0;
	for (const entry of entries) {
		if (entry.detected) detectedClients += 1;
		if (entry.servers.length > 0) configuredClients += 1;
		totalServers += entry.servers.length;
	}
	return {
		checkedClients: entries.length,
		detectedClients,
		configuredClients,
		totalServers,
	};
}

/**
 * Formats inspected client status entries as GitHub-Flavored Markdown.
 */
export function formatStatusMarkdown(
	entries: ClientStatusEntry[],
	options: { summaryOnly?: boolean } = {},
): string {
	const summary = summarizeClientStatus(entries);
	const lines: string[] = [
		"## mcphub Client Status Report",
		"",
		`- **Clients Detected:** \`${summary.detectedClients}/${summary.checkedClients}\``,
		`- **Configured Clients:** \`${summary.configuredClients}\``,
		`- **Configured Servers:** \`${summary.totalServers}\``,
		"",
	];

	if (options.summaryOnly) {
		return lines.join("\n");
	}

	if (entries.length === 0) {
		lines.push("No matching AI clients found.", "");
		return lines.join("\n");
	}

	lines.push("| Client | Detected | Servers | Installed Names |");
	lines.push("|---|---|---:|---|");
	for (const entry of entries) {
		const detectedBadge = entry.detected ? "yes" : "no";
		const names =
			entry.servers.length > 0 ? entry.servers.map((name) => `\`${name}\``).join(", ") : "—";
		lines.push(
			`| ${entry.displayName} | \`${detectedBadge}\` | ${entry.servers.length} | ${names} |`,
		);
	}
	lines.push("");
	return lines.join("\n");
}

export const statusCommand = defineCommand({
	meta: {
		name: "status",
		description: "Inspect detected AI clients and installed MCP servers",
	},
	args: {
		client: {
			type: "string",
			description: `Comma-separated client(s) to inspect (${getValidClientTypes().join(", ")})`,
			alias: "c",
		},
		server: {
			type: "string",
			description: "Comma-separated server name(s) required on matching clients",
			alias: "s",
		},
		exclude: {
			type: "string",
			description: "Comma-separated server name(s) to exclude from status output",
		},
		detected: {
			type: "boolean",
			description: "Only show detected AI clients",
			default: false,
		},
		"non-empty": {
			type: "boolean",
			description: "Only show clients with at least one matching configured server",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output raw JSON",
		},
		markdown: {
			type: "boolean",
			description: "Output Markdown report",
			default: false,
		},
		output: {
			type: "string",
			description: "Write --json, --markdown, or summary output to file",
			alias: "o",
		},
		"summary-only": {
			type: "boolean",
			description: "Output only summary counts",
			default: false,
		},
		"exit-code": {
			type: "boolean",
			description:
				"Exit with code 1 when no detected clients match (or when --server is not installed)",
			default: false,
		},
	},
	run({ args }) {
		const validClients = getValidClientTypes();
		const asJson = Boolean(args.json);
		const asMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(
			args["summary-only"] ?? (args as Record<string, unknown>).summaryOnly,
		);
		const outputPath = (args.output as string | undefined)?.trim();

		if (asJson && asMarkdown) {
			logger.error("Options --json and --markdown cannot be used together.");
			process.exit(1);
		}

		let targetClients: ClientType[] = [];
		try {
			targetClients = parseClientFilter(args.client as string | undefined, validClients);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (asJson) {
				console.log(JSON.stringify({ error: msg, validClients }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		}

		const serverArg = typeof args.server === "string" ? args.server : undefined;
		const excludeServers = parseExportServerList(args.exclude as string | undefined);
		const onlyConfigured = Boolean(args["non-empty"] ?? (args as Record<string, unknown>).nonEmpty);
		const entries = inspectClientStatus(targetClients.length > 0 ? targetClients : undefined, {
			onlyDetected: Boolean(args.detected),
			onlyConfigured,
			server: serverArg,
			excludeServers,
		});
		if (args["exit-code"] && hasStatusFailure(entries, serverArg)) {
			process.exitCode = 1;
		}
		if (asJson || asMarkdown) {
			const payload = asJson
				? JSON.stringify(summaryOnly ? summarizeClientStatus(entries) : entries, null, 2)
				: formatStatusMarkdown(entries, { summaryOnly });
			if (outputPath) {
				fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
				fs.writeFileSync(outputPath, `${payload}\n`, "utf-8");
				logger.success(`Status report written to ${outputPath}`);
			} else {
				console.log(payload);
			}
			return;
		}

		if (summaryOnly) {
			const summary = summarizeClientStatus(entries);
			const line =
				`Summary: ${summary.detectedClients}/${summary.checkedClients} clients detected, ` +
				`${summary.configuredClients} configured, ${summary.totalServers} server(s)`;
			if (outputPath) {
				fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
				fs.writeFileSync(outputPath, `${line}\n`, "utf-8");
				logger.success(`Status report written to ${outputPath}`);
			} else {
				console.log(line);
			}
			return;
		}

		logger.bold(`\n${pc.bold("AI Client MCP Status")}\n`);
		if (entries.length === 0) {
			logger.dim("  No matching AI clients found.\n");
			return;
		}
		const textLines: string[] = ["AI Client MCP Status", ""];
		for (const entry of entries) {
			const badge = entry.detected ? pc.green("detected") : pc.dim("not found");
			const count = entry.servers.length;
			textLines.push(
				`  ${entry.displayName.padEnd(16)} [${entry.detected ? "detected" : "not found"}]  ${count} server(s)`,
			);
			console.log(`  ${pc.cyan(entry.displayName.padEnd(16))} [${badge}]  ${count} server(s)`);
			if (count > 0) {
				const joined = entry.servers.join(", ");
				textLines.push(`    ${joined}`);
				console.log(`    ${pc.dim(joined)}`);
			}
		}
		if (outputPath) {
			fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
			fs.writeFileSync(outputPath, `${textLines.join("\n")}\n`, "utf-8");
			logger.success(`Status report written to ${outputPath}`);
		}
		console.log();
	},
});
