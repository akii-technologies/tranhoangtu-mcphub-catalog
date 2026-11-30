import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { importClientConfigs } from "../core/config-portability.js";
import { parseExportServerList } from "./export-command.js";

const VALID_CLIENTS = getValidClientTypes();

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
		"exit-code": {
			type: "boolean",
			description: "Exit with code 1 when servers would be or were imported",
			default: false,
		},
	},
	async run({ args }) {
		const client = args.client as ClientType | undefined;
		const asJson = Boolean(args.json);
		const isDryRun = Boolean(args["dry-run"] ?? (args as Record<string, unknown>).dryRun);
		const useExitCode = Boolean(args["exit-code"] ?? (args as Record<string, unknown>).exitCode);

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
		if (asJson) {
			console.log(JSON.stringify(report, null, 2));
			return;
		}

		const modeTag = report.dryRun ? pc.yellow(" (dry run)") : "";
		console.log(
			`\n${pc.bold("MCP Config Import")}${modeTag} — ${report.totalImported} ${report.dryRun ? "would import" : "imported"}, ${report.totalSkipped} skipped\n`,
		);
		for (const item of report.clients) {
			console.log(
				`  ${pc.bold(item.displayName)} ${pc.dim(`(${item.client})`)}: ${pc.green(`${item.imported.length}`)} imported, ${pc.dim(`${item.skipped.length} skipped`)}`,
			);
			if (item.imported.length > 0) {
				console.log(`    ${pc.green("+")} ${item.imported.join(", ")}`);
			}
		}
		console.log();
	},
});
