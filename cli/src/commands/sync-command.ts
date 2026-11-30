import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { type SyncReport, syncClientServers } from "../core/client-syncer.js";
import { parseExportServerList } from "./export-command.js";

const VALID_CLIENTS = getValidClientTypes();

export interface SyncSummary {
	targetCount: number;
	totalSynced: number;
	totalSkipped: number;
	totalPruned: number;
	hasDrift: boolean;
}

export function hasSyncDrift(report: SyncReport): boolean {
	return report.targets.some((target) => target.synced.length > 0 || target.pruned.length > 0);
}

/**
 * Aggregates synced, skipped, and pruned counts across all sync targets.
 */
export function summarizeSyncReport(report: SyncReport): SyncSummary {
	let totalSynced = 0;
	let totalSkipped = 0;
	let totalPruned = 0;
	for (const target of report.targets) {
		totalSynced += target.synced.length;
		totalSkipped += target.skipped.length;
		totalPruned += target.pruned.length;
	}
	return {
		targetCount: report.targets.length,
		totalSynced,
		totalSkipped,
		totalPruned,
		hasDrift: hasSyncDrift(report),
	};
}

function escapeSyncMarkdownCell(value: string): string {
	return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

/**
 * Formats a client sync report as GitHub-Flavored Markdown.
 */
export function formatSyncMarkdown(
	report: SyncReport,
	options: { summaryOnly?: boolean } = {},
): string {
	const summary = summarizeSyncReport(report);
	const modeLabel = report.dryRun ? "dry-run" : "apply";
	const sourceLabel = escapeSyncMarkdownCell(report.from);
	const lines: string[] = [
		"## mcphub Client Sync Report",
		"",
		`- **Source Client:** \`${sourceLabel}\` (\`${report.sourceServerCount}\` server(s))`,
		`- **Targets Checked:** \`${summary.targetCount}\``,
		`- **Mode:** \`${modeLabel}\``,
		`- **Synced:** \`${summary.totalSynced}\``,
		`- **Skipped:** \`${summary.totalSkipped}\``,
		`- **Pruned:** \`${summary.totalPruned}\``,
		`- **Drift Detected:** \`${summary.hasDrift ? "yes" : "no"}\``,
		"",
	];

	if (options.summaryOnly) {
		return lines.join("\n");
	}

	if (report.sourceServerCount === 0) {
		lines.push(`No configured servers found in \`${sourceLabel}\`.`, "");
		return lines.join("\n");
	}

	if (report.targets.length === 0) {
		lines.push("No other detected AI clients to sync into.", "");
		return lines.join("\n");
	}

	lines.push("| Target Client | Synced | Skipped | Pruned | Details |");
	lines.push("|---|---:|---:|---:|---|");
	for (const target of report.targets) {
		const details: string[] = [];
		if (target.synced.length > 0) {
			const names = target.synced.map((name) => `\`${escapeSyncMarkdownCell(name)}\``).join(", ");
			details.push(`${report.dryRun ? "would sync" : "synced"}: ${names}`);
		}
		if (target.pruned.length > 0) {
			const names = target.pruned.map((name) => `\`${escapeSyncMarkdownCell(name)}\``).join(", ");
			details.push(`${report.dryRun ? "would prune" : "pruned"}: ${names}`);
		}
		const detailText = details.length > 0 ? details.join("; ") : "in sync";
		lines.push(
			`| ${escapeSyncMarkdownCell(target.displayName)} (\`${escapeSyncMarkdownCell(target.client)}\`) | ${target.synced.length} | ${target.skipped.length} | ${target.pruned.length} | ${detailText} |`,
		);
	}
	lines.push("");
	return lines.join("\n");
}

function writeSyncOutput(outputPath: string, content: string): void {
	fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
	fs.writeFileSync(outputPath, `${content}\n`, "utf-8");
	console.log(`${pc.green("✓")} Sync report written to ${outputPath}`);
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
		markdown: {
			type: "boolean",
			description: "Output sync report as Markdown",
			default: false,
		},
		output: {
			type: "string",
			description: "Write --json, --markdown, or summary output to file",
			alias: "o",
		},
		"summary-only": {
			type: "boolean",
			description: "Output only sync summary counts",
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
		const isMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(
			args["summary-only"] ?? (args as Record<string, unknown>).summaryOnly,
		);
		const outputPath = (args.output as string | undefined)?.trim();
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

		if (isJson && isMarkdown) {
			fail("Options --json and --markdown cannot be used together.");
		}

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
			const payload = JSON.stringify(summaryOnly ? summarizeSyncReport(report) : report, null, 2);
			if (outputPath) {
				writeSyncOutput(outputPath, payload);
			} else {
				console.log(payload);
			}
			return;
		}

		if (isMarkdown) {
			const markdown = formatSyncMarkdown(report, { summaryOnly });
			if (outputPath) {
				writeSyncOutput(outputPath, markdown);
			} else {
				console.log(markdown);
			}
			return;
		}

		if (summaryOnly) {
			const summary = summarizeSyncReport(report);
			const line =
				`Summary: source=${report.from} (${report.sourceServerCount} servers), ` +
				`${summary.targetCount} target(s), ${summary.totalSynced} synced, ` +
				`${summary.totalSkipped} skipped, ${summary.totalPruned} pruned`;
			if (outputPath) {
				writeSyncOutput(outputPath, line);
			} else {
				console.log(line);
			}
			return;
		}

		const modeTag = report.dryRun ? pc.yellow(" (dry run)") : "";
		console.log(
			`\n${pc.bold("MCP Client Sync")}${modeTag} — source: ${pc.cyan(report.from)} (${report.sourceServerCount} servers)\n`,
		);

		const textLines: string[] = [
			`MCP Client Sync${report.dryRun ? " (dry run)" : ""} — source: ${report.from} (${report.sourceServerCount} servers)`,
		];

		if (report.sourceServerCount === 0) {
			console.log(pc.dim(`  No configured servers found in ${report.from}.\n`));
			textLines.push(`  No configured servers found in ${report.from}.`);
			if (outputPath) writeSyncOutput(outputPath, textLines.join("\n"));
			return;
		}
		if (report.targets.length === 0) {
			console.log(pc.dim("  No other detected AI clients to sync into.\n"));
			textLines.push("  No other detected AI clients to sync into.");
			if (outputPath) writeSyncOutput(outputPath, textLines.join("\n"));
			return;
		}

		for (const target of report.targets) {
			const pruneNote =
				report.prune || target.pruned.length > 0
					? `, ${pc.red(`${target.pruned.length} ${report.dryRun ? "would prune" : "pruned"}`)}`
					: "";
			const prunePlain =
				report.prune || target.pruned.length > 0
					? `, ${target.pruned.length} ${report.dryRun ? "would prune" : "pruned"}`
					: "";
			textLines.push(
				`  ${target.displayName} (${target.client}): ${target.synced.length} ${report.dryRun ? "would sync" : "synced"}, ${target.skipped.length} skipped${prunePlain}`,
			);
			console.log(
				`  ${pc.bold(target.displayName)} ${pc.dim(`(${target.client})`)}: ${pc.green(`${target.synced.length} ${report.dryRun ? "would sync" : "synced"}`)}, ${pc.dim(`${target.skipped.length} skipped`)}${pruneNote}`,
			);
			if (target.synced.length > 0) {
				textLines.push(`    + ${target.synced.join(", ")}`);
				console.log(`    ${pc.green("+")} ${target.synced.join(", ")}`);
			}
			if (target.pruned.length > 0) {
				textLines.push(`    - ${target.pruned.join(", ")}`);
				console.log(`    ${pc.red("-")} ${target.pruned.join(", ")}`);
			}
		}
		if (outputPath) {
			writeSyncOutput(outputPath, textLines.join("\n"));
		}
		console.log();
	},
});
