import { defineCommand } from "citty";
import pc from "picocolors";
import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { logger } from "../utils/logger.js";

export interface ClientStatusEntry {
	client: ClientType;
	displayName: string;
	detected: boolean;
	servers: string[];
}

export interface InspectClientStatusOptions {
	onlyDetected?: boolean;
	server?: string;
}

/**
 * Inspects installed AI clients and returns configured MCP server names per client.
 */
export function inspectClientStatus(
	targetClient?: ClientType,
	options: InspectClientStatusOptions = {},
): ClientStatusEntry[] {
	const types = targetClient ? [targetClient] : getValidClientTypes();
	const serverFilter = options.server?.trim();
	const entries = types.map((clientType) => {
		const handler = getClientByType(clientType);
		const detected = handler.isInstalled();
		const allServers = detected ? Object.keys(handler.listServers()).sort() : [];
		const servers = serverFilter ? allServers.filter((name) => name === serverFilter) : allServers;
		return {
			client: handler.type,
			displayName: handler.displayName,
			detected,
			servers,
		};
	});

	return entries.filter((entry) => {
		if (options.onlyDetected && !entry.detected) return false;
		if (serverFilter && entry.servers.length === 0) return false;
		return true;
	});
}

export const statusCommand = defineCommand({
	meta: {
		name: "status",
		description: "Inspect detected AI clients and installed MCP servers",
	},
	args: {
		client: {
			type: "string",
			description: `Inspect a specific client (${getValidClientTypes().join(", ")})`,
			alias: "c",
		},
		server: {
			type: "string",
			description: "Only show clients that have this server configured",
			alias: "s",
		},
		detected: {
			type: "boolean",
			description: "Only show detected AI clients",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output raw JSON",
		},
	},
	run({ args }) {
		const validClients = getValidClientTypes();
		const targetClient = args.client as ClientType | undefined;

		if (targetClient && !validClients.includes(targetClient)) {
			if (args.json) {
				console.log(
					JSON.stringify({ error: `Unknown client: ${targetClient}`, validClients }, null, 2),
				);
			} else {
				logger.error(
					`Unknown client: ${pc.bold(targetClient)}. Valid options: ${validClients.join(", ")}`,
				);
			}
			process.exit(1);
		}

		const entries = inspectClientStatus(targetClient, {
			onlyDetected: Boolean(args.detected),
			server: typeof args.server === "string" ? args.server : undefined,
		});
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
