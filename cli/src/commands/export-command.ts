import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { exportClientConfigs, exportPortableMcpServers } from "../core/config-portability.js";

const VALID_CLIENTS = getValidClientTypes();
const VALID_FORMATS = ["snapshot", "mcp-servers"] as const;
type ExportFormat = (typeof VALID_FORMATS)[number];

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
			"Export configured MCP servers from detected AI clients as a portable JSON snapshot",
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
			description: "Write the JSON snapshot to a file instead of stdout",
		},
		json: {
			type: "boolean",
			description: "Print compact machine-readable JSON (implied when piping)",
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
		const exitCode = Boolean(args["exit-code"] ?? (args as Record<string, unknown>).exitCode);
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

		const emitExportResult = (
			payload: unknown,
			serverCount: number,
			formatFileMessage: (targetPath: string) => string,
		): void => {
			const serialized = `${JSON.stringify(payload, null, asJson ? 0 : 2)}\n`;
			if (args.output) {
				const targetPath = path.resolve(args.output);
				fs.mkdirSync(path.dirname(targetPath), { recursive: true });
				fs.writeFileSync(targetPath, serialized, "utf-8");
				if (asJson) {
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

		if (format === "mcp-servers") {
			const portable = exportPortableMcpServers(client, opts);
			emitExportResult(
				{ mcpServers: portable.mcpServers },
				portable.serverCount,
				(targetPath) =>
					`Exported ${pc.bold(String(portable.serverCount))} servers (mcpServers format) to ${pc.cyan(targetPath)}`,
			);
			return;
		}

		const snapshot = exportClientConfigs(client, opts);
		emitExportResult(
			snapshot,
			snapshot.serverCount,
			(targetPath) =>
				`Exported ${pc.bold(String(snapshot.serverCount))} servers from ${Object.keys(snapshot.clients).length} client(s) to ${pc.cyan(targetPath)}`,
		);
	},
});
