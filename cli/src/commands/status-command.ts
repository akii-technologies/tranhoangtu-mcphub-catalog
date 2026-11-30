import { defineCommand } from "citty";
import pc from "picocolors";
import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { parseServerFilter } from "../core/client-differ.js";
import { logger } from "../utils/logger.js";
import { parseExportServerList } from "./export-command.js";
import { parseClientFilter } from "./install-command.js";

export interface ClientStatusEntry {
	client: ClientType;
	displayName: string;
	detected: boolean;
	servers: string[];
}

export interface InspectClientStatusOptions {
	onlyDetected?: boolean;
	onlyConfigured?: boolean;
	server?: string;
	excludeServers?: string[];
}

export function hasStatusFailure(entries: ClientStatusEntry[], requireServer?: string): boolean {
	if (parseServerFilter(requireServer)) {
		return entries.length === 0;
	}
	return !entries.some((entry) => entry.detected);
}

/**
 * Inspects installed AI clients and returns configured MCP server names per client.
 */
export function inspectClientStatus(
	targetClient?: ClientType | ClientType[],
	options: InspectClientStatusOptions = {},
): ClientStatusEntry[] {
	const types = Array.isArray(targetClient)
		? targetClient.length > 0
			? targetClient
			: getValidClientTypes()
		: targetClient
			? [targetClient]
			: getValidClientTypes();
	const serverFilters = parseServerFilter(options.server);
	const excludeSet =
		options.excludeServers && options.excludeServers.length > 0
			? new Set(options.excludeServers)
			: undefined;
	const entries = types.map((clientType) => {
		const handler = getClientByType(clientType);
		const detected = handler.isInstalled();
		const allServers = detected ? Object.keys(handler.listServers()).sort() : [];
		const allowedServers = excludeSet
			? allServers.filter((name) => !excludeSet.has(name))
			: allServers;
		const servers = serverFilters
			? allowedServers.filter((name) => serverFilters.includes(name))
			: allowedServers;
		return {
			client: handler.type,
			displayName: handler.displayName,
			detected,
			servers,
			_hadServers: allServers.length > 0,
		};
	});

	return entries
		.filter((entry) => {
			if (options.onlyDetected && !entry.detected) return false;
			if (options.onlyConfigured && entry.servers.length === 0) return false;
			if (excludeSet && entry._hadServers && entry.servers.length === 0) return false;
			if (serverFilters && entry.servers.length === 0) return false;
			return true;
		})
		.map(({ _hadServers: _, ...rest }) => rest);
}

export const statusCommand = defineCommand({
	meta: {
		name: "status",
		description: "Inspect detected AI clients and installed MCP servers",
	},
	args: {
		client: {
			type: "string",
			description: `Comma-separated client(s) to inspect (${getValidClientTypes().join(", ")})`,
			alias: "c",
		},
		server: {
			type: "string",
			description: "Comma-separated server name(s) required on matching clients",
			alias: "s",
		},
		exclude: {
			type: "string",
			description: "Comma-separated server name(s) to exclude from status output",
		},
		detected: {
			type: "boolean",
			description: "Only show detected AI clients",
			default: false,
		},
		"non-empty": {
			type: "boolean",
			description: "Only show clients with at least one matching configured server",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output raw JSON",
		},
		"exit-code": {
			type: "boolean",
			description:
				"Exit with code 1 when no detected clients match (or when --server is not installed)",
			default: false,
		},
	},
	run({ args }) {
		const validClients = getValidClientTypes();
		let targetClients: ClientType[] = [];
		try {
			targetClients = parseClientFilter(args.client as string | undefined, validClients);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (args.json) {
				console.log(JSON.stringify({ error: msg, validClients }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		}

		const serverArg = typeof args.server === "string" ? args.server : undefined;
		const excludeServers = parseExportServerList(args.exclude as string | undefined);
		const onlyConfigured = Boolean(args["non-empty"] ?? (args as Record<string, unknown>).nonEmpty);
		const entries = inspectClientStatus(targetClients.length > 0 ? targetClients : undefined, {
			onlyDetected: Boolean(args.detected),
			onlyConfigured,
			server: serverArg,
			excludeServers,
		});
		if (args["exit-code"] && hasStatusFailure(entries, serverArg)) {
			process.exitCode = 1;
		}
		if (args.json) {
			console.log(JSON.stringify(entries, null, 2));
			return;
		}

		logger.bold(`\n${pc.bold("AI Client MCP Status")}\n`);
		if (entries.length === 0) {
			logger.dim("  No matching AI clients found.\n");
			return;
		}
		for (const entry of entries) {
			const badge = entry.detected ? pc.green("detected") : pc.dim("not found");
			const count = entry.servers.length;
			console.log(`  ${pc.cyan(entry.displayName.padEnd(16))} [${badge}]  ${count} server(s)`);
			if (count > 0) {
				console.log(`    ${pc.dim(entry.servers.join(", "))}`);
			}
		}
		console.log();
	},
});
