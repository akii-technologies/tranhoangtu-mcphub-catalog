import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import {
	type ClientDiffReport,
	applyOnlyChanged,
	diffClientConfigs,
	hasClientDiff,
	parseServerFilter,
	summarizeClientDiff,
} from "../core/client-differ.js";

const VALID_CLIENTS = getValidClientTypes();

function escapeMarkdownCell(value: string): string {
	return value.replaceAll("|", "\\|").replaceAll("\n", " ");
}

/**
 * Formats a client configuration diff report as GitHub-Flavored Markdown.
 */
export function formatDiffMarkdown(
	report: ClientDiffReport,
	options: { summaryOnly?: boolean } = {},
): string {
	const summary = summarizeClientDiff(report);
	const leftLabel = escapeMarkdownCell(report.leftDisplayName);
	const rightLabel = escapeMarkdownCell(report.rightDisplayName);
	const leftSlug = escapeMarkdownCell(report.left);
	const rightSlug = escapeMarkdownCell(report.right);
	const lines: string[] = [
		"## mcphub Client Diff Report",
		"",
		`- **Comparison:** \`${leftLabel}\` (\`${leftSlug}\`) vs \`${rightLabel}\` (\`${rightSlug}\`)`,
		`- **Servers Compared:** \`${summary.totalCompared}\``,
		`- **Identical:** \`${summary.identicalCount}\``,
		`- **Only in ${leftSlug}:** \`${summary.onlyLeftCount}\``,
		`- **Only in ${rightSlug}:** \`${summary.onlyRightCount}\``,
		`- **Changed:** \`${summary.changedCount}\``,
		`- **Drift Detected:** \`${summary.hasDiff ? "yes" : "no"}\``,
		"",
	];

	if (options.summaryOnly) {
		return lines.join("\n");
	}

	if (summary.totalCompared === 0) {
		lines.push("No configured MCP servers found on either client.", "");
		return lines.join("\n");
	}

	if (!summary.hasDiff) {
		lines.push("Both clients are in sync across all compared servers.", "");
		return lines.join("\n");
	}

	lines.push("| Server | Status | Details |");
	lines.push("|---|---|---|");
	for (const name of report.onlyLeft) {
		lines.push(`| \`${escapeMarkdownCell(name)}\` | only-left | Only in \`${leftSlug}\` |`);
	}
	for (const name of report.onlyRight) {
		lines.push(`| \`${escapeMarkdownCell(name)}\` | only-right | Only in \`${rightSlug}\` |`);
	}
	for (const item of report.changed) {
		const fields = item.fields.map((field) => `\`${escapeMarkdownCell(field)}\``).join(", ");
		lines.push(`| \`${escapeMarkdownCell(item.name)}\` | changed | Differing fields: ${fields} |`);
	}
	for (const name of report.identical) {
		lines.push(`| \`${escapeMarkdownCell(name)}\` | identical | In sync |`);
	}
	lines.push("");
	return lines.join("\n");
}

function writeDiffOutput(outputPath: string, content: string): void {
	fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
	fs.writeFileSync(outputPath, `${content}\n`, "utf-8");
	console.log(`${pc.green("✓")} Diff report written to ${outputPath}`);
}

export const diffCommand = defineCommand({
	meta: {
		name: "diff",
		description: "Compare MCP server configurations between two AI clients",
	},
	args: {
		left: {
			type: "string",
			description: `Left client (${VALID_CLIENTS.join(", ")})`,
			required: true,
		},
		right: {
			type: "string",
			description: `Right client (${VALID_CLIENTS.join(", ")})`,
			required: true,
		},
		server: {
			type: "string",
			description: "Comma-separated server names to compare",
			alias: "s",
		},
		exclude: {
			type: "string",
			description: "Comma-separated server names to exclude from diff",
		},
		"only-changed": {
			type: "boolean",
			description: "Hide identical servers from diff output",
			default: false,
		},
		"exit-code": {
			type: "boolean",
			description: "Exit with code 2 when configuration differences are detected",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output diff report as JSON",
			default: false,
		},
		markdown: {
			type: "boolean",
			description: "Output diff report as Markdown",
			default: false,
		},
		output: {
			type: "string",
			description: "Write --json, --markdown, or summary output to file",
			alias: "o",
		},
		"summary-only": {
			type: "boolean",
			description: "Output only diff summary counts",
			default: false,
		},
	},
	run({ args }) {
		const isJson = Boolean(args.json);
		const isMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(
			args["summary-only"] ?? (args as Record<string, unknown>).summaryOnly,
		);
		const outputPath = (args.output as string | undefined)?.trim();
		const useExitCode = Boolean(args["exit-code"] ?? (args as Record<string, unknown>).exitCode);
		const onlyChanged = Boolean(
			args["only-changed"] ?? (args as Record<string, unknown>).onlyChanged,
		);
		const serverFilter = parseServerFilter(args.server as string | undefined);
		const excludeFilter = parseServerFilter(args.exclude as string | undefined);
		const left = args.left as ClientType;
		const right = args.right as ClientType;

		if (isJson && isMarkdown) {
			console.error(`${pc.red("✗")} Options --json and --markdown cannot be used together.`);
			process.exit(1);
		}

		let report: ReturnType<typeof diffClientConfigs>;
		try {
			report = diffClientConfigs(left, right, serverFilter, excludeFilter);
		} catch (err) {
			const message = err instanceof Error ? err.message : String(err);
			if (isJson) {
				console.log(JSON.stringify({ error: message }, null, 2));
			} else {
				console.error(`${pc.red("✗")} ${message}`);
			}
			process.exit(1);
		}

		const drifted = hasClientDiff(report);
		const outputReport = applyOnlyChanged(report, onlyChanged);

		if (isJson) {
			const payload = JSON.stringify(
				summaryOnly ? summarizeClientDiff(outputReport) : outputReport,
				null,
				2,
			);
			if (outputPath) {
				writeDiffOutput(outputPath, payload);
			} else {
				console.log(payload);
			}
			if (useExitCode && drifted) {
				process.exit(2);
			}
			return;
		}

		if (isMarkdown) {
			const markdown = formatDiffMarkdown(outputReport, { summaryOnly });
			if (outputPath) {
				writeDiffOutput(outputPath, markdown);
			} else {
				console.log(markdown);
			}
			if (useExitCode && drifted) {
				process.exit(2);
			}
			return;
		}

		if (summaryOnly) {
			const summary = summarizeClientDiff(outputReport);
			const summaryLine =
				`Summary: ${report.left} vs ${report.right} — ${summary.totalCompared} compared, ` +
				`${summary.onlyLeftCount} only-left, ${summary.onlyRightCount} only-right, ` +
				`${summary.changedCount} changed, ${summary.identicalCount} identical`;
			if (outputPath) {
				writeDiffOutput(outputPath, summaryLine);
			} else {
				console.log(summaryLine);
			}
			if (useExitCode && drifted) {
				process.exit(2);
			}
			return;
		}

		const textLines: string[] = [
			`MCP Client Diff — ${report.leftDisplayName} (${report.left}) vs ${report.rightDisplayName} (${report.right})`,
			`  + Only in ${report.left} (${report.onlyLeft.length}):${report.onlyLeft.length > 0 ? ` ${report.onlyLeft.join(", ")}` : ""}`,
			`  - Only in ${report.right} (${report.onlyRight.length}):${report.onlyRight.length > 0 ? ` ${report.onlyRight.join(", ")}` : ""}`,
			`  ~ Changed (${report.changed.length}):${report.changed.map((item) => ` ${item.name} [${item.fields.join(", ")}]`).join(",")}`,
		];
		if (!onlyChanged) {
			textLines.push(`  = Identical (${report.identical.length})`);
		}

		console.log(
			`\n${pc.bold("MCP Client Diff")} — ${pc.cyan(report.leftDisplayName)} (${report.left}) vs ${pc.cyan(report.rightDisplayName)} (${report.right})\n`,
		);
		console.log(`  ${pc.green(`+ Only in ${report.left}`)} (${report.onlyLeft.length}):`);
		if (report.onlyLeft.length > 0) {
			console.log(`    ${report.onlyLeft.join(", ")}`);
		}
		console.log(`  ${pc.yellow(`- Only in ${report.right}`)} (${report.onlyRight.length}):`);
		if (report.onlyRight.length > 0) {
			console.log(`    ${report.onlyRight.join(", ")}`);
		}
		console.log(`  ${pc.magenta("~ Changed")} (${report.changed.length}):`);
		for (const item of report.changed) {
			console.log(`    ${item.name} [${item.fields.join(", ")}]`);
		}
		if (!onlyChanged) {
			console.log(`  ${pc.dim(`= Identical (${report.identical.length})`)}`);
		}
		if (outputPath) {
			writeDiffOutput(outputPath, textLines.join("\n"));
		}
		console.log();

		if (useExitCode && drifted) {
			process.exit(2);
		}
	},
});
