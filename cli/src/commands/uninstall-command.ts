import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { buildUninstallPlan, uninstallDirect } from "../core/direct-uninstaller.js";
import { logger } from "../utils/logger.js";
import { parseClientFilter } from "./install-command.js";

const VALID_CLIENTS: ClientType[] = getValidClientTypes();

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

		let targetClients: ClientType[] = [];
		try {
			targetClients = parseClientFilter(args.client as string | undefined, VALID_CLIENTS);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (asJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		}

		if (isDryRun) {
			const plan =
				targetClients.length > 0
					? targetClients.flatMap((c) => buildUninstallPlan(serverName, c))
					: buildUninstallPlan(serverName);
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
				if (exitCode && !hasPlannedRemoval(plan)) {
					process.exit(1);
				}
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
			if (exitCode && !hasPlannedRemoval(plan)) {
				process.exit(1);
			}
			return;
		}

		const results =
			targetClients.length > 0
				? targetClients.flatMap((c) => uninstallDirect(serverName, c))
				: uninstallDirect(serverName);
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
			if (exitCode && !hasRemovedTarget(results)) {
				process.exit(1);
			}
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
