import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { buildUninstallPlan, uninstallDirect } from "../core/direct-uninstaller.js";
import { logger } from "../utils/logger.js";

const VALID_CLIENTS: ClientType[] = getValidClientTypes();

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
			description: `Target a specific client (${VALID_CLIENTS.join(", ")})`,
			alias: "c",
		},
		"dry-run": {
			type: "boolean",
			description: "Preview planned removals without modifying config files",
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
		const targetClient = args.client as ClientType | undefined;
		const isDryRun = Boolean(args["dry-run"] ?? (args as Record<string, unknown>).dryRun);
		const asJson = Boolean(args.json);

		if (targetClient && !VALID_CLIENTS.includes(targetClient)) {
			const msg = `Unknown client: ${targetClient}. Valid options: ${VALID_CLIENTS.join(", ")}`;
			if (asJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(
					`Unknown client: ${pc.bold(targetClient)}. Valid options: ${VALID_CLIENTS.join(", ")}`,
				);
			}
			process.exit(1);
		}

		if (isDryRun) {
			const plan = buildUninstallPlan(serverName, targetClient);
			if (asJson) {
				console.log(
					JSON.stringify(
						{
							dryRun: true,
							server: serverName,
							targets: plan,
						},
						null,
						2,
					),
				);
				return;
			}

			if (plan.length === 0) {
				logger.warn("No AI client configs detected on this machine.");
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
			return;
		}

		const results = uninstallDirect(serverName, targetClient);
		if (asJson) {
			console.log(
				JSON.stringify(
					{
						dryRun: false,
						server: serverName,
						results: results.map((r) => ({
							client: r.client.type,
							displayName: r.client.displayName,
							removed: r.removed,
							...(r.error ? { error: r.error } : {}),
						})),
					},
					null,
					2,
				),
			);
			return;
		}

		if (results.length === 0) {
			logger.warn("No AI client configs detected on this machine.");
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
		}
	},
});
