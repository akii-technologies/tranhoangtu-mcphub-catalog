import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { syncClientServers } from "../core/client-syncer.js";

const VALID_CLIENTS = getValidClientTypes();

export const syncCommand = defineCommand({
	meta: {
		name: "sync",
		description: "Sync MCP server configs from one AI client to others",
	},
	args: {
		from: {
			type: "string",
			description: `Source client (${VALID_CLIENTS.join(", ")})`,
			required: true,
		},
		to: {
			type: "string",
			description: `Target client (${VALID_CLIENTS.join(", ")}); defaults to all other detected clients`,
		},
		dryRun: {
			type: "boolean",
			description: "Preview servers that would be copied without writing config files",
			default: false,
		},
		overwrite: {
			type: "boolean",
			description: "Overwrite existing server entries on target clients",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
	},
	async run({ args }) {
		const from = args.from as ClientType;
		if (!VALID_CLIENTS.includes(from)) {
			console.error(
				`${pc.red("✗")} Unknown source client "${from}". Valid options: ${VALID_CLIENTS.join(", ")}`,
			);
			process.exit(1);
		}

		const to = args.to as ClientType | undefined;
		if (to && !VALID_CLIENTS.includes(to)) {
			console.error(
				`${pc.red("✗")} Unknown target client "${to}". Valid options: ${VALID_CLIENTS.join(", ")}`,
			);
			process.exit(1);
		}

		let report: ReturnType<typeof syncClientServers>;
		try {
			report = syncClientServers({
				from,
				to,
				dryRun: Boolean(args.dryRun),
				overwrite: Boolean(args.overwrite),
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
			`\n${pc.bold("MCP Client Sync")}${modeTag} — source: ${pc.cyan(report.from)} (${report.sourceServerCount} servers)\n`,
		);

		if (report.sourceServerCount === 0) {
			console.log(pc.dim(`  No configured servers found in ${report.from}.\n`));
			return;
		}
		if (report.targets.length === 0) {
			console.log(pc.dim("  No other detected AI clients to sync into.\n"));
			return;
		}

		for (const target of report.targets) {
			console.log(
				`  ${pc.bold(target.displayName)} ${pc.dim(`(${target.client})`)}: ${pc.green(`${target.synced.length} ${report.dryRun ? "would sync" : "synced"}`)}, ${pc.dim(`${target.skipped.length} skipped`)}`,
			);
			if (target.synced.length > 0) {
				console.log(`    ${pc.green("+")} ${target.synced.join(", ")}`);
			}
		}
		console.log();
	},
});
