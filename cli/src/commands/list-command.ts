import { defineCommand } from "citty";
import pc from "picocolors";
import type { RegistryServer } from "../clients/types.js";
import { listAllServers } from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";

export interface ListFilterOptions {
	category?: string;
	tag?: string;
	source?: string;
	verified?: boolean;
}

/**
 * Filters registry servers by category, tag, package source, or verified status.
 */
export function filterServers(
	servers: RegistryServer[],
	opts: ListFilterOptions,
): RegistryServer[] {
	const category = opts.category?.trim().toLowerCase();
	const tag = opts.tag?.trim().toLowerCase();
	const source = opts.source?.trim().toLowerCase();

	return servers.filter((s) => {
		if (category && s.category.toLowerCase() !== category) return false;
		if (source && s.source.toLowerCase() !== source) return false;
		if (opts.verified && !s.verified) return false;
		if (tag && !(s.tags ?? []).some((t) => t.toLowerCase() === tag)) return false;
		return true;
	});
}

export const listCommand = defineCommand({
	meta: {
		name: "list",
		description: "List all available MCP servers in the registry",
	},
	args: {
		category: {
			type: "string",
			description: "Filter by category (e.g. database, web, ai)",
			alias: "c",
		},
		tag: {
			type: "string",
			description: "Filter by server tag (case-insensitive exact match)",
			alias: "t",
		},
		source: {
			type: "string",
			description: "Filter by package source (e.g. npm, pypi, docker)",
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
		const servers = listAllServers();

		const filtered = filterServers(servers, {
			category: args.category,
			tag: args.tag,
			source: args.source,
			verified: Boolean(args.verified),
		});

		if (args.json) {
			console.log(JSON.stringify(filtered, null, 2));
			return;
		}

		if (filtered.length === 0) {
			logger.warn(
				args.category || args.tag || args.source || args.verified
					? "No servers matched the specified filters."
					: "Registry is empty.",
			);
			return;
		}

		// Group by category for display
		const byCategory = new Map<string, typeof filtered>();
		for (const server of filtered) {
			const group = byCategory.get(server.category) ?? [];
			group.push(server);
			byCategory.set(server.category, group);
		}

		logger.bold(`\n${pc.bold("Available MCP Servers")} (${filtered.length} total)\n`);

		for (const [category, list] of [...byCategory.entries()].sort()) {
			console.log(pc.bold(pc.yellow(`  ${category}`)));
			for (const s of list) {
				const verified = s.verified ? pc.green(" ✔") : "";
				const name = pc.cyan(s.name.padEnd(26));
				console.log(`    ${name}${verified}  ${pc.dim(s.description)}`);
			}
			console.log();
		}

		console.log(pc.dim(`  ✔ = verified  |  Run ${pc.bold("mcphub info <server>")} for details\n`));
	},
});
