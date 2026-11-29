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
	noEnv?: boolean;
	limit?: number;
}

/**
 * Parses a positive integer `--limit` argument or returns undefined when omitted.
 */
export function parsePositiveLimit(raw: string | undefined): number | undefined {
	if (raw === undefined || raw.trim() === "") return undefined;
	const trimmed = raw.trim();
	if (!/^\d+$/.test(trimmed)) {
		throw new Error(`Invalid --limit value: ${raw}. Expected a positive integer.`);
	}
	const parsed = Number.parseInt(trimmed, 10);
	if (!Number.isSafeInteger(parsed) || parsed < 1) {
		throw new Error(`Invalid --limit value: ${raw}. Expected a positive integer.`);
	}
	return parsed;
}

/**
 * Resolves citty `--no-env` flag (mri sets `args.env = false` for `--no-*` flags).
 */
export function isNoEnvFlag(args: Record<string, unknown>): boolean {
	return Boolean(args["no-env"] ?? args.noEnv) || args.env === false;
}

/**
 * Filters registry servers by category, tag, package source, verified status, env requirement, and limit.
 */
export function filterServers(
	servers: RegistryServer[],
	opts: ListFilterOptions,
): RegistryServer[] {
	const category = opts.category?.trim().toLowerCase();
	const tag = opts.tag?.trim().toLowerCase();
	const source = opts.source?.trim().toLowerCase();

	const matched = servers.filter((s) => {
		if (category && s.category.toLowerCase() !== category) return false;
		if (source && s.source.toLowerCase() !== source) return false;
		if (opts.verified && !s.verified) return false;
		if (tag && !(s.tags ?? []).some((t) => t.toLowerCase() === tag)) return false;
		if (opts.noEnv && Object.keys(s.config.env ?? {}).length > 0) return false;
		return true;
	});

	if (opts.limit !== undefined && opts.limit > 0) {
		return matched.slice(0, opts.limit);
	}
	return matched;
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
		json: {
			type: "boolean",
			description: "Output raw JSON",
		},
	},
	run({ args }) {
		const noEnv = isNoEnvFlag(args as Record<string, unknown>);
		let limit: number | undefined;
		try {
			limit = parsePositiveLimit(args.limit);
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

		const servers = listAllServers();

		const filtered = filterServers(servers, {
			category: args.category,
			tag: args.tag,
			source: args.source,
			verified: Boolean(args.verified),
			noEnv,
			limit,
		});

		if (args.json) {
			console.log(JSON.stringify(filtered, null, 2));
			return;
		}

		if (filtered.length === 0) {
			logger.warn(
				args.category || args.tag || args.source || args.verified || noEnv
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
