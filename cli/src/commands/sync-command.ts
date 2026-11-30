import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { type SyncReport, syncClientServers } from "../core/client-syncer.js";
import { parseExportServerList } from "./export-command.js";

const VALID_CLIENTS = getValidClientTypes();

export function hasSyncDrift(report: SyncReport): boolean {
	return report.targets.some((target) => target.synced.length > 0 || target.pruned.length > 0);
}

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
		server: {
			type: "string",
			description: "Comma-separated list of server names to sync from source",
		},
		exclude: {
			type: "string",
			description: "Comma-separated list of server names to exclude from sync and prune",
		},
		"dry-run": {
			type: "boolean",
			description: "Preview servers that would be copied without writing config files",
			default: false,
		},
		overwrite: {
			type: "boolean",
			description: "Overwrite existing server entries on target clients",
			default: false,
		},
		prune: {
			type: "boolean",
			description: "Remove target servers that are absent from the source client",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
		"exit-code": {
			type: "boolean",
			description:
				"Exit with code 1 when target clients have pending or applied sync/prune changes",
			default: false,
		},
	},
	async run({ args }) {
		const isJson = Boolean(args.json);
		const isDryRun = Boolean(args["dry-run"] ?? (args as Record<string, unknown>).dryRun);
		const servers = parseExportServerList(args.server as string | undefined);
		const excludeServers = parseExportServerList(args.exclude as string | undefined);

		const fail = (message: string): never => {
			if (isJson) {
				console.log(JSON.stringify({ error: message }, null, 2));
			} else {
				console.error(`${pc.red("✗")} ${message}`);
			}
			return process.exit(1);
		};

		const from = args.from as ClientType;
		if (!VALID_CLIENTS.includes(from)) {
			fail(`Unknown source client "${from}". Valid options: ${VALID_CLIENTS.join(", ")}`);
		}

		const to = args.to as ClientType | undefined;
		if (to && !VALID_CLIENTS.includes(to)) {
			fail(`Unknown target client "${to}". Valid options: ${VALID_CLIENTS.join(", ")}`);
		}

		let report: ReturnType<typeof syncClientServers>;
		try {
			report = syncClientServers({
				from,
				to,
				dryRun: isDryRun,
				overwrite: Boolean(args.overwrite),
				prune: Boolean(args.prune),
				servers,
				excludeServers,
			});
		} catch (err) {
			return fail(err instanceof Error ? err.message : String(err));
		}

		if (args["exit-code"] && hasSyncDrift(report)) {
			process.exitCode = 1;
		}
		if (isJson) {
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
			const pruneNote =
				report.prune || target.pruned.length > 0
					? `, ${pc.red(`${target.pruned.length} ${report.dryRun ? "would prune" : "pruned"}`)}`
					: "";
			console.log(
				`  ${pc.bold(target.displayName)} ${pc.dim(`(${target.client})`)}: ${pc.green(`${target.synced.length} ${report.dryRun ? "would sync" : "synced"}`)}, ${pc.dim(`${target.skipped.length} skipped`)}${pruneNote}`,
			);
			if (target.synced.length > 0) {
				console.log(`    ${pc.green("+")} ${target.synced.join(", ")}`);
			}
			if (target.pruned.length > 0) {
				console.log(`    ${pc.red("-")} ${target.pruned.join(", ")}`);
			}
		}
		console.log();
	},
});
