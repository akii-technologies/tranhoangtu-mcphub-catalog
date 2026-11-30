import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType, ServerEntry } from "../clients/types.js";
import {
	type ConfigSnapshot,
	exportClientConfigs,
	exportPortableMcpServers,
} from "../core/config-portability.js";

const VALID_CLIENTS = getValidClientTypes();
const VALID_FORMATS = ["snapshot", "mcp-servers"] as const;
type ExportFormat = (typeof VALID_FORMATS)[number];

export interface ExportSummary {
	format: ExportFormat;
	clientCount: number;
	serverCount: number;
	uniqueServerCount: number;
	stdioCount: number;
	remoteCount: number;
}

export function isEmptyExport(serverCount: number): boolean {
	return serverCount <= 0;
}

export function parseExportServerList(raw: unknown): string[] {
	if (typeof raw !== "string") return [];
	return raw
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
}

function escapeExportMdCell(value: string): string {
	return value.replaceAll("|", "\\|").replaceAll("\r", "").replaceAll("\n", " ");
}

function formatEntryTarget(entry: ServerEntry): { transport: "stdio" | "remote"; target: string } {
	if (entry.url) {
		return { transport: "remote", target: entry.url };
	}
	const cmd = [entry.command ?? "", ...(entry.args ?? [])].join(" ").trim();
	return { transport: "stdio", target: cmd || "—" };
}

/**
 * Computes aggregate client, server, and transport counts for an exported configuration snapshot.
 */
export function summarizeExportSnapshot(
	snapshot: ConfigSnapshot,
	format: ExportFormat = "snapshot",
): ExportSummary {
	const entries = Object.entries(snapshot.clients) as [
		ClientType,
		Record<string, ServerEntry> | undefined,
	][];
	const uniqueServers = new Set<string>();
	let totalCount = 0;
	let stdioCount = 0;
	let remoteCount = 0;

	for (const [, clientMap] of entries) {
		if (!clientMap) continue;
		for (const [name, entry] of Object.entries(clientMap)) {
			const seen = uniqueServers.has(name);
			uniqueServers.add(name);
			if (format === "mcp-servers" && seen) continue;
			totalCount += 1;
			if (entry.url) remoteCount += 1;
			else stdioCount += 1;
		}
	}

	return {
		format,
		clientCount: entries.length,
		serverCount: format === "mcp-servers" ? uniqueServers.size : totalCount,
		uniqueServerCount: uniqueServers.size,
		stdioCount,
		remoteCount,
	};
}

/**
 * Formats an exported MCP server snapshot as a GitHub-Flavored Markdown report.
 */
export function formatExportMarkdown(
	snapshot: ConfigSnapshot,
	options: { format?: ExportFormat; summaryOnly?: boolean } = {},
): string {
	const format = options.format ?? "snapshot";
	const summary = summarizeExportSnapshot(snapshot, format);
	const lines: string[] = [
		"## mcphub Export Report",
		"",
		`- **Format:** \`${summary.format}\``,
		`- **Clients:** \`${summary.clientCount}\``,
		`- **Servers Exported:** \`${summary.serverCount}\` (\`${summary.uniqueServerCount}\` unique)`,
		`- **Transports:** \`${summary.stdioCount}\` stdio, \`${summary.remoteCount}\` remote`,
		"",
	];

	if (options.summaryOnly) {
		return `${lines.join("\n")}\n`;
	}

	if (summary.serverCount === 0) {
		lines.push("No MCP servers matched the export filter.", "");
		return `${lines.join("\n")}\n`;
	}

	lines.push("| Client | Server | Transport | Target |");
	lines.push("|---|---|---|---|");
	const seenPortable = new Set<string>();
	for (const [clientType, clientMap] of Object.entries(snapshot.clients) as [
		ClientType,
		Record<string, ServerEntry> | undefined,
	][]) {
		if (!clientMap) continue;
		const displayName = VALID_CLIENTS.includes(clientType)
			? getClientByType(clientType).displayName
			: clientType;
		for (const [serverName, entry] of Object.entries(clientMap)) {
			if (format === "mcp-servers") {
				if (seenPortable.has(serverName)) continue;
				seenPortable.add(serverName);
			}
			const { transport, target } = formatEntryTarget(entry);
			lines.push(
				`| ${escapeExportMdCell(displayName)} (\`${clientType}\`) | \`${escapeExportMdCell(serverName)}\` | \`${transport}\` | \`${escapeExportMdCell(target)}\` |`,
			);
		}
	}
	lines.push("");
	return `${lines.join("\n")}\n`;
}

function failExport(msg: string, asJson: boolean): never {
	if (asJson) {
		console.log(JSON.stringify({ error: msg }, null, 2));
	} else {
		console.error(`${pc.red("✗")} ${msg}`);
	}
	process.exit(1);
}

export const exportCommand = defineCommand({
	meta: {
		name: "export",
		description:
			"Export configured MCP servers from detected AI clients as a portable JSON or Markdown report",
	},
	args: {
		client: {
			type: "string",
			description: `Export only one AI client (${VALID_CLIENTS.join(", ")})`,
		},
		server: {
			type: "string",
			description: "Comma-separated list of server names to include in export",
		},
		exclude: {
			type: "string",
			description: "Comma-separated list of server names to omit from export",
		},
		format: {
			type: "string",
			description: "Export format: snapshot (default) or mcp-servers (.mcp.json)",
			default: "snapshot",
		},
		output: {
			type: "string",
			alias: "o",
			description: "Write the export payload or Markdown report to a file instead of stdout",
		},
		json: {
			type: "boolean",
			description: "Print compact machine-readable JSON (implied when piping)",
			default: false,
		},
		markdown: {
			type: "boolean",
			description: "Output Markdown export report",
			default: false,
		},
		"summary-only": {
			type: "boolean",
			description: "Output only summary counts",
			default: false,
		},
		"exit-code": {
			type: "boolean",
			description: "Exit with code 1 if zero servers matched the export",
			default: false,
		},
	},
	async run({ args }) {
		const asJson = Boolean(args.json);
		const isMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(
			args["summary-only"] ?? (args as Record<string, unknown>).summaryOnly,
		);
		const exitCode = Boolean(args["exit-code"] ?? (args as Record<string, unknown>).exitCode);

		if (asJson && isMarkdown) {
			failExport("Options --json and --markdown cannot be used together.", false);
		}

		const client = args.client as ClientType | undefined;
		if (client && !VALID_CLIENTS.includes(client)) {
			failExport(`Unknown client "${client}". Valid options: ${VALID_CLIENTS.join(", ")}`, asJson);
		}

		const format = (args.format ?? "snapshot") as ExportFormat;
		if (!VALID_FORMATS.includes(format)) {
			failExport(`Unknown format "${format}". Valid options: ${VALID_FORMATS.join(", ")}`, asJson);
		}

		const servers = parseExportServerList(args.server);
		const excludeServers = parseExportServerList(args.exclude);
		const opts = {
			...(servers.length > 0 ? { servers } : {}),
			...(excludeServers.length > 0 ? { excludeServers } : {}),
		};

		const emitSerialized = (
			serialized: string,
			serverCount: number,
			formatFileMessage: (targetPath: string) => string,
			echoStdoutOnWrite: boolean,
		): void => {
			if (args.output) {
				const targetPath = path.resolve(args.output);
				fs.mkdirSync(path.dirname(targetPath), { recursive: true });
				fs.writeFileSync(targetPath, serialized, "utf-8");
				if (echoStdoutOnWrite) {
					console.log(serialized.trim());
				} else {
					console.log(`\n${pc.green("✓")} ${formatFileMessage(targetPath)}\n`);
				}
			} else {
				process.stdout.write(serialized);
			}
			if (exitCode && isEmptyExport(serverCount)) {
				process.exitCode = 1;
			}
		};

		const snapshot = exportClientConfigs(client, opts);

		if (isMarkdown) {
			const summary = summarizeExportSnapshot(snapshot, format);
			const markdown = formatExportMarkdown(snapshot, { format, summaryOnly });
			emitSerialized(
				markdown,
				summary.serverCount,
				(targetPath) =>
					`Exported Markdown report (${pc.bold(String(summary.serverCount))} server(s)) to ${pc.cyan(targetPath)}`,
				false,
			);
			return;
		}

		if (format === "mcp-servers") {
			const summary = summarizeExportSnapshot(snapshot, format);
			const portable = exportPortableMcpServers(client, opts);
			const payload = summaryOnly ? summary : { mcpServers: portable.mcpServers };
			emitSerialized(
				`${JSON.stringify(payload, null, asJson ? 0 : 2)}\n`,
				portable.serverCount,
				(targetPath) =>
					`Exported ${pc.bold(String(portable.serverCount))} servers (mcpServers format) to ${pc.cyan(targetPath)}`,
				asJson,
			);
			return;
		}

		const payload = summaryOnly ? summarizeExportSnapshot(snapshot, format) : snapshot;
		emitSerialized(
			`${JSON.stringify(payload, null, asJson ? 0 : 2)}\n`,
			snapshot.serverCount,
			(targetPath) =>
				`Exported ${pc.bold(String(snapshot.serverCount))} servers from ${Object.keys(snapshot.clients).length} client(s) to ${pc.cyan(targetPath)}`,
			asJson,
		);
	},
});
