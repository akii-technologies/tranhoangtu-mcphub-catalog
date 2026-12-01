import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import {
	type UninstallPreviewItem,
	buildUninstallPlan,
	uninstallDirect,
} from "../core/direct-uninstaller.js";
import { logger } from "../utils/logger.js";
import { parseClientFilter } from "./install-command.js";
import { escapeListMdCell, writeListOutputFile } from "./list-command.js";

const VALID_CLIENTS: ClientType[] = getValidClientTypes();

export interface UninstallSummary {
	server: string;
	dryRun: boolean;
	targetCount: number;
	removedCount: number;
	notInstalledCount: number;
	failedCount: number;
}

export type UninstallReportInput =
	| {
			dryRun: true;
			server: string;
			targets: Array<
				Pick<UninstallPreviewItem, "clientType" | "displayName" | "detected" | "action">
			>;
	  }
	| {
			dryRun: false;
			server: string;
			results: Array<{
				client: ClientType;
				displayName: string;
				removed: boolean;
				error?: string;
			}>;
	  };

/**
 * Computes aggregate target and status counts for `mcphub uninstall`.
 */
export function summarizeUninstallOutcome(report: UninstallReportInput): UninstallSummary {
	if (report.dryRun) {
		let removedCount = 0;
		let notInstalledCount = 0;
		for (const item of report.targets) {
			if (item.action === "remove") removedCount += 1;
			else notInstalledCount += 1;
		}
		return {
			server: report.server,
			dryRun: true,
			targetCount: report.targets.length,
			removedCount,
			notInstalledCount,
			failedCount: 0,
		};
	}

	let removedCount = 0;
	let notInstalledCount = 0;
	let failedCount = 0;
	for (const r of report.results) {
		if (r.error) failedCount += 1;
		else if (r.removed) removedCount += 1;
		else notInstalledCount += 1;
	}
	return {
		server: report.server,
		dryRun: false,
		targetCount: report.results.length,
		removedCount,
		notInstalledCount,
		failedCount,
	};
}

/**
 * Formats an uninstall plan or live uninstall execution result as GitHub-Flavored Markdown.
 */
export function formatUninstallMarkdown(
	report: UninstallReportInput,
	options: { summaryOnly?: boolean } = {},
): string {
	const summary = summarizeUninstallOutcome(report);
	const lines: string[] = [
		report.dryRun ? "## mcphub Uninstall Plan (Dry Run)" : "## mcphub Uninstall Report",
		"",
		`- **Server:** \`${escapeListMdCell(summary.server)}\``,
		`- **Mode:** \`${summary.dryRun ? "dry-run" : "apply"}\``,
		`- **Targets:** \`${summary.targetCount}\``,
	];

	if (report.dryRun) {
		lines.push(
			`- **Would Remove:** \`${summary.removedCount}\``,
			`- **Not Configured:** \`${summary.notInstalledCount}\``,
		);
	} else {
		lines.push(
			`- **Removed:** \`${summary.removedCount}\``,
			`- **Not Installed:** \`${summary.notInstalledCount}\``,
			`- **Failed:** \`${summary.failedCount}\``,
		);
	}
	lines.push("");

	if (options.summaryOnly) {
		return `${lines.join("\n")}\n`;
	}

	if (summary.targetCount === 0) {
		lines.push("_No target AI clients detected or selected._", "");
		return `${lines.join("\n")}\n`;
	}

	if (report.dryRun) {
		lines.push("| Client | Type | Action | Details |", "|---|---|---|---|");
		for (const item of report.targets) {
			lines.push(
				`| ${escapeListMdCell(item.displayName)} | \`${escapeListMdCell(item.clientType)}\` | \`${item.action}\` | ${item.detected ? "detected" : "not detected"} |`,
			);
		}
		lines.push("");
		return `${lines.join("\n")}\n`;
	}

	lines.push("| Client | Type | Status | Details |", "|---|---|---|---|");
	for (const item of report.results) {
		const status = item.error ? "failed" : item.removed ? "removed" : "not_installed";
		const details = item.error ? escapeListMdCell(item.error) : "—";
		lines.push(
			`| ${escapeListMdCell(item.displayName)} | \`${escapeListMdCell(item.client)}\` | \`${status}\` | ${details} |`,
		);
	}
	lines.push("");
	return `${lines.join("\n")}\n`;
}

/**
 * Writes an uninstall report payload to disk, creating missing parent directories if needed.
 */
export function writeUninstallOutputFile(outputPath: string, content: string): string {
	return writeListOutputFile(outputPath, content);
}

/**
 * Returns true if a dry-run uninstall plan targets at least one configured client.
 */
export function hasPlannedRemoval(plan: Array<{ action: string }>): boolean {
	return plan.some((item) => item.action === "remove");
}

/**
 * Returns true if at least one client had the server removed.
 */
export function hasRemovedTarget(results: Array<{ removed: boolean }>): boolean {
	return results.some((result) => result.removed);
}

export const uninstallCommand = defineCommand({
	meta: {
		name: "uninstall",
		description: "Remove an MCP server from AI client configs",
	},
	args: {
		server: {
			type: "positional",
			description: "Server name to remove",
			required: true,
		},
		client: {
			type: "string",
			description: `Target client(s), comma-separated (${VALID_CLIENTS.join(", ")})`,
			alias: "c",
		},
		"dry-run": {
			type: "boolean",
			description: "Preview planned removals without modifying config files",
			default: false,
		},
		"exit-code": {
			type: "boolean",
			description: "Exit with code 1 when the server was not installed in any targeted client",
			default: false,
		},
		markdown: {
			type: "boolean",
			description: "Output uninstall plan or result as Markdown",
			default: false,
		},
		output: {
			type: "string",
			alias: "o",
			description: "Write uninstall report output to a file",
		},
		"summary-only": {
			type: "boolean",
			description: "Emit only aggregate target and status counts",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
	},
	run({ args }) {
		const serverName = args.server as string;
		const isDryRun = Boolean(args["dry-run"] ?? (args as Record<string, unknown>).dryRun);
		const exitCode = Boolean(args["exit-code"] ?? (args as Record<string, unknown>).exitCode);
		const asJson = Boolean(args.json);
		const asMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(
			args["summary-only"] ?? (args as Record<string, unknown>).summaryOnly,
		);
		const outputPath =
			typeof args.output === "string" ? args.output.trim() || undefined : undefined;

		const failCli = (msg: string): never => {
			if (asJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		};

		if (asJson && asMarkdown) {
			failCli("Cannot combine --json and --markdown.");
		}

		let targetClients: ClientType[] = [];
		try {
			targetClients = parseClientFilter(args.client as string | undefined, VALID_CLIENTS);
		} catch (err) {
			failCli(err instanceof Error ? err.message : String(err));
		}

		if (isDryRun) {
			const plan =
				targetClients.length > 0
					? targetClients.flatMap((c) => buildUninstallPlan(serverName, c))
					: buildUninstallPlan(serverName);
			const reportPayload: UninstallReportInput = {
				dryRun: true,
				server: serverName,
				targets: plan,
			};
			const shouldFail = exitCode && !hasPlannedRemoval(plan);

			if (asMarkdown) {
				const md = formatUninstallMarkdown(reportPayload, { summaryOnly });
				if (outputPath) {
					const written = writeUninstallOutputFile(outputPath, md);
					console.log(
						`\n${pc.green("✓")} Uninstall Markdown report written to ${pc.cyan(written)}\n`,
					);
				} else {
					process.stdout.write(md);
				}
				if (shouldFail) process.exit(1);
				return;
			}

			if (asJson) {
				const jsonOut = JSON.stringify(
					summaryOnly ? summarizeUninstallOutcome(reportPayload) : reportPayload,
					null,
					2,
				);
				if (outputPath) {
					writeUninstallOutputFile(outputPath, jsonOut);
				}
				console.log(jsonOut);
				if (shouldFail) process.exit(1);
				return;
			}

			if (summaryOnly || outputPath) {
				const md = formatUninstallMarkdown(reportPayload, { summaryOnly });
				if (outputPath) {
					const written = writeUninstallOutputFile(outputPath, md);
					console.log(`\n${pc.green("✓")} Uninstall plan written to ${pc.cyan(written)}\n`);
				} else {
					process.stdout.write(md);
				}
				if (shouldFail) process.exit(1);
				return;
			}

			if (plan.length === 0) {
				logger.warn("No AI client configs detected on this machine.");
				if (exitCode) {
					process.exit(1);
				}
				return;
			}

			logger.info(`[dry-run] Planned uninstall for ${pc.bold(serverName)}:`);
			for (const item of plan) {
				if (item.action === "remove") {
					logger.success(`  ${item.displayName}: would remove ${pc.bold(serverName)}`);
				} else {
					logger.dim(`  ${item.displayName}: not installed`);
				}
			}
			logger.dim("\n  No config files were modified.");
			if (shouldFail) {
				process.exit(1);
			}
			return;
		}

		const results =
			targetClients.length > 0
				? targetClients.flatMap((c) => uninstallDirect(serverName, c))
				: uninstallDirect(serverName);
		const reportPayload: UninstallReportInput = {
			dryRun: false,
			server: serverName,
			results: results.map((r) => ({
				client: r.client.type,
				displayName: r.client.displayName,
				removed: r.removed,
				...(r.error ? { error: r.error } : {}),
			})),
		};
		const shouldFail = exitCode && !hasRemovedTarget(results);

		if (asMarkdown) {
			const md = formatUninstallMarkdown(reportPayload, { summaryOnly });
			if (outputPath) {
				const written = writeUninstallOutputFile(outputPath, md);
				console.log(
					`\n${pc.green("✓")} Uninstall Markdown report written to ${pc.cyan(written)}\n`,
				);
			} else {
				process.stdout.write(md);
			}
			if (shouldFail) process.exit(1);
			return;
		}

		if (asJson) {
			const jsonOut = JSON.stringify(
				summaryOnly ? summarizeUninstallOutcome(reportPayload) : reportPayload,
				null,
				2,
			);
			if (outputPath) {
				writeUninstallOutputFile(outputPath, jsonOut);
			}
			console.log(jsonOut);
			if (shouldFail) process.exit(1);
			return;
		}

		if (summaryOnly || outputPath) {
			const md = formatUninstallMarkdown(reportPayload, { summaryOnly });
			if (outputPath) {
				const written = writeUninstallOutputFile(outputPath, md);
				console.log(`\n${pc.green("✓")} Uninstall report written to ${pc.cyan(written)}\n`);
			} else {
				process.stdout.write(md);
			}
			if (shouldFail) process.exit(1);
			return;
		}

		if (results.length === 0) {
			logger.warn("No AI client configs detected on this machine.");
			if (exitCode) {
				process.exit(1);
			}
			return;
		}

		let removedCount = 0;
		for (const r of results) {
			if (r.error) {
				logger.error(`  ${r.client.displayName}: ${r.error}`);
			} else if (r.removed) {
				logger.success(`  ${r.client.displayName}: removed ${pc.bold(serverName)}`);
				removedCount++;
			} else {
				logger.dim(`  ${r.client.displayName}: not installed`);
			}
		}

		if (removedCount === 0) {
			logger.warn(`Server "${serverName}" was not configured in any targeted client.`);
			if (exitCode) {
				process.exit(1);
			}
		}
	},
});
