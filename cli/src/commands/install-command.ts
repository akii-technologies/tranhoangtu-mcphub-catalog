import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { buildInstallPlan, installDirect } from "../core/direct-installer.js";
import { delegateToMcpman, isMcpmanInstalled } from "../core/mcpman-bridge.js";
import { findServer } from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";

const VALID_CLIENTS: ClientType[] = getValidClientTypes();

/**
 * Determines whether install should delegate to mcpman instead of writing client configs directly.
 */
export function shouldDelegateToMcpman(opts: {
	targetClient?: string;
	asJson: boolean;
	direct: boolean;
	mcpmanInstalled: boolean;
}): boolean {
	return !opts.targetClient && !opts.asJson && !opts.direct && opts.mcpmanInstalled;
}

export const installCommand = defineCommand({
	meta: {
		name: "install",
		description: "Install an MCP server to detected AI clients",
	},
	args: {
		server: {
			type: "positional",
			description: "Server name from registry",
			required: true,
		},
		client: {
			type: "string",
			description: `Target a specific client (${VALID_CLIENTS.join(", ")})`,
			alias: "c",
		},
		"dry-run": {
			type: "boolean",
			description: "Preview planned client config changes without writing files",
			default: false,
		},
		direct: {
			type: "boolean",
			description: "Write directly to detected AI client config files without delegating to mcpman",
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
		const direct = Boolean(args.direct);
		const asJson = Boolean(args.json);

		// Validate --client flag if provided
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

		// Look up server in registry
		const server = findServer(serverName);
		if (!server) {
			if (asJson) {
				console.log(JSON.stringify({ error: `Server not found: ${serverName}` }, null, 2));
			} else {
				logger.error(`Server not found: ${pc.bold(serverName)}`);
				logger.dim(`Run ${pc.bold("mcphub search <query>")} to find servers.`);
			}
			process.exit(1);
			return; // unreachable — narrows server to RegistryServer for TS
		}

		if (isDryRun) {
			const plan = buildInstallPlan(server.name, server.config, targetClient);
			if (asJson) {
				console.log(
					JSON.stringify(
						{
							dryRun: true,
							server: server.name,
							package: server.package,
							...plan,
						},
						null,
						2,
					),
				);
				return;
			}

			logger.info(`[dry-run] Planned install for ${pc.bold(server.name)} (${server.package}):`);
			if (plan.targetClients.length === 0) {
				logger.warn("No AI clients detected. Pass --client <client> to preview a target config.");
				return;
			}
			for (const item of plan.targetClients) {
				const badge = item.action === "overwrite" ? pc.yellow("overwrite") : pc.green("create");
				logger.info(`  ${item.displayName} (${item.clientType}): ${badge}`);
			}
			if (plan.placeholderEnvVars.length > 0) {
				logger.warn(
					`  Placeholder env vars to replace before use: ${plan.placeholderEnvVars.join(", ")}`,
				);
			}
			logger.dim("\n  No config files were modified.");
			return;
		}

		if (!asJson) {
			logger.info(`Installing ${pc.bold(server.name)} (${server.package})…`);
		}

		// Delegate to mcpman if available and human output for all detected clients unless --direct
		if (
			shouldDelegateToMcpman({
				targetClient,
				asJson,
				direct,
				mcpmanInstalled: isMcpmanInstalled(),
			})
		) {
			logger.dim("  mcpman detected — delegating install…");
			const ok = delegateToMcpman(server.package);
			if (ok) {
				logger.success(`Installed via mcpman: ${pc.bold(server.name)}`);
			} else {
				logger.error("mcpman install failed. Falling back to direct install…");
				runDirectInstall(serverName, server, targetClient, asJson);
			}
			return;
		}

		runDirectInstall(serverName, server, targetClient, asJson);
	},
});

function runDirectInstall(
	serverName: string,
	server: { config: import("../clients/types.js").ServerEntry },
	targetClient: ClientType | undefined,
	asJson: boolean,
): void {
	const results = installDirect(serverName, server.config, targetClient);

	if (asJson) {
		console.log(
			JSON.stringify(
				{
					dryRun: false,
					server: serverName,
					results: results.map((r) => ({
						client: r.client.type,
						displayName: r.client.displayName,
						success: r.success,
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
		logger.warn(
			"No AI clients found. Install Claude Desktop, Cursor, VS Code, Windsurf, Claude Code, Zed, or Gemini CLI first.",
		);
		return;
	}

	let anySuccess = false;
	for (const r of results) {
		if (r.success) {
			logger.success(`  ${r.client.displayName}`);
			anySuccess = true;
		} else {
			logger.error(`  ${r.client.displayName}: ${r.error}`);
		}
	}

	if (anySuccess) {
		logger.dim("\n  Restart your AI client to load the new MCP server.");
	}
}
