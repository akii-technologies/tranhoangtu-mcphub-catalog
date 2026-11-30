import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import {
	applyOnlyChanged,
	diffClientConfigs,
	hasClientDiff,
	parseServerFilter,
} from "../core/client-differ.js";

const VALID_CLIENTS = getValidClientTypes();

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
	},
	run({ args }) {
		const isJson = Boolean(args.json);
		const useExitCode = Boolean(args["exit-code"] ?? (args as Record<string, unknown>).exitCode);
		const onlyChanged = Boolean(
			args["only-changed"] ?? (args as Record<string, unknown>).onlyChanged,
		);
		const serverFilter = parseServerFilter(args.server as string | undefined);
		const excludeFilter = parseServerFilter(args.exclude as string | undefined);
		const left = args.left as ClientType;
		const right = args.right as ClientType;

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
			console.log(JSON.stringify(outputReport, null, 2));
			if (useExitCode && drifted) {
				process.exit(2);
			}
			return;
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
		console.log();

		if (useExitCode && drifted) {
			process.exit(2);
		}
	},
});
