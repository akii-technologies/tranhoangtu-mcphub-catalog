import { defineCommand } from "citty";
import pc from "picocolors";
import { searchServers } from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";
import { filterServers } from "./list-command.js";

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
			description: "Filter matches by exact tag",
			alias: "t",
		},
		source: {
			type: "string",
			description: "Filter matches by package source (e.g. npm, pypi, docker)",
			alias: "s",
		},
		verified: {
			type: "boolean",
			description: "Only show verified servers",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output raw JSON",
		},
	},
	run({ args }) {
		const query = args.query as string;
		const results = filterServers(searchServers(query), {
			category: args.category,
			tag: args.tag,
			source: args.source,
			verified: Boolean(args.verified),
		});

		if (args.json) {
			console.log(JSON.stringify(results, null, 2));
			return;
		}

		if (results.length === 0) {
			logger.warn(`No servers matched: ${pc.bold(query)}`);
			logger.dim("Try: mcphub list");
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
