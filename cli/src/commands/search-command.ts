import { defineCommand } from "citty";
import pc from "picocolors";
import { searchServers } from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";
import type { CategoryOrder } from "./categories-command.js";
import {
	type ServerSortField,
	filterServers,
	isNoEnvFlag,
	parseListQueryArgs,
} from "./list-command.js";

/**
 * Returns true when `mcphub search --exit-code` should fail on zero matches.
 */
export function shouldFailEmptySearch(resultsCount: number, exitCodeFlag: boolean): boolean {
	return exitCodeFlag && resultsCount === 0;
}

export const searchCommand = defineCommand({
	meta: {
		name: "search",
		description: "Search MCP servers by name, tag, or category",
	},
	args: {
		query: {
			type: "positional",
			description: "Search query",
			required: true,
		},
		category: {
			type: "string",
			description: "Filter matches by category",
			alias: "c",
		},
		tag: {
			type: "string",
			description: "Filter matches by tag(s) (comma-separated, case-insensitive)",
			alias: "t",
		},
		source: {
			type: "string",
			description: "Filter matches by package source(s) (comma-separated, e.g. npm,pypi,docker)",
			alias: "s",
		},
		exclude: {
			type: "string",
			description: "Comma-separated server names to exclude from results",
		},
		verified: {
			type: "boolean",
			description: "Only show verified servers",
			default: false,
		},
		"no-env": {
			type: "boolean",
			description: "Only show servers requiring no environment variables",
			default: false,
		},
		limit: {
			type: "string",
			description: "Maximum number of servers to return",
			alias: "n",
		},
		sort: {
			type: "string",
			description: "Sort results by field (name|category|verified)",
		},
		order: {
			type: "string",
			description: "Sort direction (asc|desc)",
		},
		"exit-code": {
			type: "boolean",
			description: "Exit with code 1 when no matching servers are found",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output raw JSON",
		},
	},
	run({ args }) {
		const query = args.query as string;
		const noEnv = isNoEnvFlag(args as Record<string, unknown>);
		let queryOpts: { limit?: number; sort?: ServerSortField; order?: CategoryOrder };
		try {
			queryOpts = parseListQueryArgs({
				limit: args.limit,
				sort: args.sort,
				order: args.order as string | undefined,
			});
		} catch (err) {
			const message = (err as Error).message;
			if (args.json) {
				console.log(JSON.stringify({ error: message }, null, 2));
			} else {
				logger.error(message);
			}
			process.exit(1);
			return;
		}

		const results = filterServers(searchServers(query), {
			category: args.category,
			tag: args.tag,
			source: args.source,
			exclude: args.exclude,
			verified: Boolean(args.verified),
			noEnv,
			limit: queryOpts.limit,
			sort: queryOpts.sort,
			order: queryOpts.order,
		});

		if (args.json) {
			console.log(JSON.stringify(results, null, 2));
			if (shouldFailEmptySearch(results.length, Boolean(args["exit-code"]))) {
				process.exitCode = 1;
			}
			return;
		}

		if (results.length === 0) {
			logger.warn(`No servers matched: ${pc.bold(query)}`);
			logger.dim("Try: mcphub list");
			if (shouldFailEmptySearch(results.length, Boolean(args["exit-code"]))) {
				process.exitCode = 1;
			}
			return;
		}

		logger.bold(
			`\n${pc.bold("Search results")} for "${pc.cyan(query)}" — ${results.length} found\n`,
		);

		for (const s of results) {
			const verified = s.verified ? pc.green(" ✔ verified") : "";
			console.log(`  ${pc.bold(pc.cyan(s.name))}${verified}  ${pc.dim(`[${s.category}]`)}`);
			console.log(`    ${s.description}`);
			if (s.tags && s.tags.length > 0) {
				console.log(`    ${pc.dim(`tags: ${s.tags.join(", ")}`)}`);
			}
			console.log();
		}

		console.log(
			pc.dim(
				`  Run ${pc.bold("mcphub info <server>")} for details or ${pc.bold("mcphub install <server>")} to install\n`,
			),
		);
	},
});
