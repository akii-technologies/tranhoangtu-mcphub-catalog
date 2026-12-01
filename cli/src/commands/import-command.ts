import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { type ImportReport, importClientConfigs } from "../core/config-portability.js";
import { parseExportServerList } from "./export-command.js";

const VALID_CLIENTS = getValidClientTypes();

export interface ImportSummary {
	dryRun: boolean;
	overwrite: boolean;
	totalImported: number;
	totalSkipped: number;
	clientCount: number;
	changedClientCount: number;
	clients: Array<{
		client: ClientType;
		displayName: string;
		importedCount: number;
		skippedCount: number;
	}>;
}

function escapeImportMdCell(value: string): string {
	return value.replaceAll("|", "\\|").replaceAll("\r", "").replaceAll("\n", " ");
}

/**
 * Computes aggregate per-client and total import counts from an {@link ImportReport}.
 */
export function summarizeImportReport(report: ImportReport): ImportSummary {
	return {
		dryRun: report.dryRun,
		overwrite: report.overwrite,
		totalImported: report.totalImported,
		totalSkipped: report.totalSkipped,
		clientCount: report.clients.length,
		changedClientCount: report.clients.filter((c) => c.imported.length > 0).length,
		clients: report.clients.map((item) => ({
			client: item.client,
			displayName: item.displayName,
			importedCount: item.imported.length,
			skippedCount: item.skipped.length,
		})),
	};
}

/**
 * Formats an MCP configuration import report as a GitHub-Flavored Markdown report.
 */
export function formatImportMarkdown(
	report: ImportReport,
	options: { summaryOnly?: boolean } = {},
): string {
	const summary = summarizeImportReport(report);
	const modeLabel = report.dryRun ? "dry-run" : "apply";
	const overwriteNote = report.overwrite ? " (`overwrite`)" : "";
	const actionVerb = report.dryRun ? "Would Import" : "Imported";
	const lines: string[] = [
		"## mcphub Import Report",
		"",
		`- **Mode:** \`${modeLabel}\`${overwriteNote}`,
		`- **Clients:** \`${summary.clientCount}\` (\`${summary.changedClientCount}\` with changes)`,
		`- **${actionVerb}:** \`${summary.totalImported}\``,
		`- **Skipped:** \`${summary.totalSkipped}\``,
		"",
	];

	if (options.summaryOnly) {
		return `${lines.join("\n")}\n`;
	}

	if (report.clients.length === 0) {
		lines.push("_No client entries matched the import filter._", "");
		return `${lines.join("\n")}\n`;
	}

	lines.push("| Client | Imported | Skipped | Servers |");
	lines.push("|---|---|---|---|");
	for (const item of report.clients) {
		const serversCell =
			item.imported.length > 0
				? item.imported.map((s) => `\`${escapeImportMdCell(s)}\``).join(", ")
				: "—";
		lines.push(
			`| ${escapeImportMdCell(item.displayName)} (\`${item.client}\`) | \`${item.imported.length}\` | \`${item.skipped.length}\` | ${serversCell} |`,
		);
	}
	lines.push("");
	return `${lines.join("\n")}\n`;
}

/**
 * Writes an import report payload to disk, creating missing parent directories.
 */
export function writeImportOutputFile(outputPath: string, content: string): string {
	const targetPath = path.resolve(outputPath);
	fs.mkdirSync(path.dirname(targetPath), { recursive: true });
	const normalized = content.endsWith("\n") ? content : `${content}\n`;
	fs.writeFileSync(targetPath, normalized, "utf-8");
	return targetPath;
}

export function hasImportedChanges(report: { totalImported: number }): boolean {
	return report.totalImported > 0;
}

export function filterImportSnapshot(
	snapshot: unknown,
	servers: string[],
	excludeServers: string[] = [],
): unknown {
	const allowList = servers.map((s) => s.trim()).filter(Boolean);
	const excludeSet = new Set(excludeServers.map((s) => s.trim().toLowerCase()).filter(Boolean));
	if (
		(allowList.length === 0 && excludeSet.size === 0) ||
		typeof snapshot !== "object" ||
		snapshot === null ||
		Array.isArray(snapshot)
	) {
		return snapshot;
	}
	const allow = allowList.length > 0 ? new Set(allowList) : null;
	const shouldKeep = (name: string): boolean =>
		(allow === null || allow.has(name)) && !excludeSet.has(name.toLowerCase());
	const obj = snapshot as Record<string, unknown>;
	const clone: Record<string, unknown> = { ...obj };

	if (
		typeof obj.mcpServers === "object" &&
		obj.mcpServers !== null &&
		!Array.isArray(obj.mcpServers)
	) {
		const filteredMcp: Record<string, unknown> = {};
		for (const [name, entry] of Object.entries(obj.mcpServers as Record<string, unknown>)) {
			if (shouldKeep(name)) {
				filteredMcp[name] = entry;
			}
		}
		clone.mcpServers = filteredMcp;
	}

	if (typeof obj.clients === "object" && obj.clients !== null && !Array.isArray(obj.clients)) {
		const filteredClients: Record<string, unknown> = {};
		for (const [clientKey, serversObj] of Object.entries(obj.clients as Record<string, unknown>)) {
			if (typeof serversObj === "object" && serversObj !== null && !Array.isArray(serversObj)) {
				const kept: Record<string, unknown> = {};
				for (const [name, entry] of Object.entries(serversObj as Record<string, unknown>)) {
					if (shouldKeep(name)) {
						kept[name] = entry;
					}
				}
				filteredClients[clientKey] = kept;
			}
		}
		clone.clients = filteredClients;
	}

	return clone;
}

function failImport(msg: string, asJson: boolean): never {
	if (asJson) {
		console.log(JSON.stringify({ error: msg }, null, 2));
	} else {
		console.error(`${pc.red("✗")} ${msg}`);
	}
	process.exit(1);
}

export const importCommand = defineCommand({
	meta: {
		name: "import",
		description:
			"Import MCP server entries from an exported JSON snapshot or mcpServers file into AI clients",
	},
	args: {
		file: {
			type: "positional",
			description: "Path to a JSON snapshot created by `mcphub export` or `mcphub bundle export`",
			required: true,
		},
		client: {
			type: "string",
			description: `Restrict import to one client (${VALID_CLIENTS.join(", ")})`,
		},
		server: {
			type: "string",
			description: "Comma-separated list of server names to import",
		},
		exclude: {
			type: "string",
			description: "Comma-separated list of server names to exclude from import",
		},
		overwrite: {
			type: "boolean",
			description: "Overwrite existing server entries instead of skipping them",
			default: false,
		},
		"dry-run": {
			type: "boolean",
			description: "Preview entries that would be imported without writing config files",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output import report as JSON",
			default: false,
		},
		markdown: {
			type: "boolean",
			description: "Output Markdown import report",
			default: false,
		},
		output: {
			type: "string",
			alias: "o",
			description: "Write --json, --markdown, or text report payload to a file",
		},
		"summary-only": {
			type: "boolean",
			description: "Output only summary counts without per-server details",
			default: false,
		},
		"exit-code": {
			type: "boolean",
			description: "Exit with code 1 when servers would be or were imported",
			default: false,
		},
	},
	async run({ args }) {
		const client = args.client as ClientType | undefined;
		const asJson = Boolean(args.json);
		const asMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(
			args["summary-only"] ?? (args as Record<string, unknown>).summaryOnly,
		);
		const outputPath =
			typeof args.output === "string" ? args.output.trim() || undefined : undefined;
		const isDryRun = Boolean(args["dry-run"] ?? (args as Record<string, unknown>).dryRun);
		const useExitCode = Boolean(args["exit-code"] ?? (args as Record<string, unknown>).exitCode);

		if (asJson && asMarkdown) {
			failImport("Cannot combine --json and --markdown.", false);
		}

		if (client && !VALID_CLIENTS.includes(client)) {
			failImport(`Unknown client "${client}". Valid options: ${VALID_CLIENTS.join(", ")}`, asJson);
		}

		const filePath = path.resolve(args.file);
		if (!fs.existsSync(filePath)) {
			failImport(`Snapshot file not found: ${filePath}`, asJson);
		}

		let snapshot: unknown;
		try {
			snapshot = JSON.parse(fs.readFileSync(filePath, "utf-8"));
		} catch (err) {
			failImport(
				`Failed to parse JSON snapshot: ${err instanceof Error ? err.message : String(err)}`,
				asJson,
			);
		}

		const serverFilter = parseExportServerList(args.server as string | undefined) ?? [];
		const excludeFilter = parseExportServerList(args.exclude as string | undefined) ?? [];
		const filteredSnapshot = filterImportSnapshot(snapshot, serverFilter, excludeFilter);

		let report: ReturnType<typeof importClientConfigs>;
		try {
			report = importClientConfigs(filteredSnapshot, {
				client,
				overwrite: Boolean(args.overwrite),
				dryRun: isDryRun,
			});
		} catch (err) {
			failImport(err instanceof Error ? err.message : String(err), asJson);
		}

		if (useExitCode && hasImportedChanges(report)) {
			process.exitCode = 1;
		}
		if (asMarkdown) {
			const md = formatImportMarkdown(report, { summaryOnly });
			if (outputPath) {
				const written = writeImportOutputFile(outputPath, md);
				console.log(`\n${pc.green("✓")} Import Markdown report written to ${pc.cyan(written)}\n`);
			} else {
				process.stdout.write(md);
			}
			return;
		}
		if (asJson) {
			const payload = summaryOnly ? summarizeImportReport(report) : report;
			const jsonText = JSON.stringify(payload, null, 2);
			if (outputPath) {
				writeImportOutputFile(outputPath, jsonText);
			}
			console.log(jsonText);
			return;
		}

		const plainLines: string[] = [];
		const modeLabel = report.dryRun ? " (dry run)" : "";
		const verb = report.dryRun ? "would import" : "imported";
		const headerPlain = `MCP Config Import${modeLabel} — ${report.totalImported} ${verb}, ${report.totalSkipped} skipped`;
		plainLines.push(headerPlain);
		console.log(
			`\n${pc.bold("MCP Config Import")}${report.dryRun ? pc.yellow(" (dry run)") : ""} — ${report.totalImported} ${verb}, ${report.totalSkipped} skipped\n`,
		);
		for (const item of report.clients) {
			plainLines.push(
				`  ${item.displayName} (${item.client}): ${item.imported.length} imported, ${item.skipped.length} skipped`,
			);
			console.log(
				`  ${pc.bold(item.displayName)} ${pc.dim(`(${item.client})`)}: ${pc.green(`${item.imported.length}`)} imported, ${pc.dim(`${item.skipped.length} skipped`)}`,
			);
			if (!summaryOnly && item.imported.length > 0) {
				plainLines.push(`    + ${item.imported.join(", ")}`);
				console.log(`    ${pc.green("+")} ${item.imported.join(", ")}`);
			}
		}
		if (outputPath) {
			const written = writeImportOutputFile(outputPath, plainLines.join("\n"));
			console.log(`\n${pc.green("✓")} Import report written to ${pc.cyan(written)}\n`);
			return;
		}
		console.log();
	},
});
