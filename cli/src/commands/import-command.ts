import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { importClientConfigs } from "../core/config-portability.js";

const VALID_CLIENTS = getValidClientTypes();

export const importCommand = defineCommand({
	meta: {
		name: "import",
		description: "Import MCP server entries from an exported JSON snapshot into AI clients",
	},
	args: {
		file: {
			type: "positional",
			description: "Path to a JSON snapshot created by `mcphub export`",
			required: true,
		},
		client: {
			type: "string",
			description: `Restrict import to one client (${VALID_CLIENTS.join(", ")})`,
		},
		overwrite: {
			type: "boolean",
			description: "Overwrite existing server entries instead of skipping them",
			default: false,
		},
		dryRun: {
			type: "boolean",
			description: "Preview entries that would be imported without writing config files",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output import report as JSON",
			default: false,
		},
	},
	async run({ args }) {
		const client = args.client as ClientType | undefined;
		if (client && !VALID_CLIENTS.includes(client)) {
			console.error(
				`${pc.red("✗")} Unknown client "${client}". Valid options: ${VALID_CLIENTS.join(", ")}`,
			);
			process.exit(1);
		}

		const filePath = path.resolve(args.file);
		if (!fs.existsSync(filePath)) {
			console.error(`${pc.red("✗")} Snapshot file not found: ${filePath}`);
			process.exit(1);
		}

		let snapshot: unknown;
		try {
			snapshot = JSON.parse(fs.readFileSync(filePath, "utf-8"));
		} catch (err) {
			console.error(
				`${pc.red("✗")} Failed to parse JSON snapshot: ${err instanceof Error ? err.message : String(err)}`,
			);
			process.exit(1);
		}

		let report: ReturnType<typeof importClientConfigs>;
		try {
			report = importClientConfigs(snapshot, {
				client,
				overwrite: Boolean(args.overwrite),
				dryRun: Boolean(args.dryRun),
			});
		} catch (err) {
			console.error(`${pc.red("✗")} ${err instanceof Error ? err.message : String(err)}`);
			process.exit(1);
		}

		if (args.json) {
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
