import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType, ServerEntry } from "../clients/types.js";
import {
	buildInstallPlan,
	findPlaceholderEnvVars,
	installDirect,
} from "../core/direct-installer.js";
import { delegateToMcpman, isMcpmanInstalled } from "../core/mcpman-bridge.js";
import { findServer } from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";

const VALID_CLIENTS: ClientType[] = getValidClientTypes();
const RESERVED_ENV_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function parseClientFilter(
	raw: string | undefined,
	validClients: readonly ClientType[],
): ClientType[] {
	if (!raw || raw.trim() === "") {
		return [];
	}
	const valid = new Set(validClients);
	const out: ClientType[] = [];
	const seen = new Set<ClientType>();
	for (const part of raw.split(",")) {
		const candidate = part.trim() as ClientType;
		if (!candidate) continue;
		if (!valid.has(candidate)) {
			throw new Error(`Unknown client: ${candidate}. Valid options: ${validClients.join(", ")}`);
		}
		if (!seen.has(candidate)) {
			seen.add(candidate);
			out.push(candidate);
		}
	}
	return out;
}

export function parseEnvOverrides(raw: string | string[] | undefined): Record<string, string> {
	if (raw === undefined) {
		return {};
	}
	const items = Array.isArray(raw) ? raw : [raw];
	const out: Record<string, string> = {};
	for (const item of items) {
		const eq = item.indexOf("=");
		if (eq <= 0) {
			throw new Error(`Invalid --env value "${item}". Expected KEY=VALUE.`);
		}
		const key = item.slice(0, eq).trim();
		const value = item.slice(eq + 1);
		if (!key || RESERVED_ENV_KEYS.has(key)) {
			throw new Error(`Invalid environment variable key "${key}".`);
		}
		out[key] = value;
	}
	return out;
}

export function applyServerEnv(entry: ServerEntry, overrides: Record<string, string>): ServerEntry {
	const keys = Object.keys(overrides);
	if (keys.length === 0) {
		return entry;
	}
	return {
		...entry,
		env: {
			...(entry.env ?? {}),
			...overrides,
		},
	};
}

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
			description: `Target client(s), comma-separated (${VALID_CLIENTS.join(", ")})`,
			alias: "c",
		},
		env: {
			type: "string",
			description: "Override environment variable(s) as KEY=VALUE",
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
		const isDryRun = Boolean(args["dry-run"] ?? (args as Record<string, unknown>).dryRun);
		const direct = Boolean(args.direct);
		const asJson = Boolean(args.json);

		const failCli = (msg: string): never => {
			if (asJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		};

		let targetClients: ClientType[] = [];
		try {
			targetClients = parseClientFilter(args.client as string | undefined, VALID_CLIENTS);
		} catch (err) {
			failCli(err instanceof Error ? err.message : String(err));
		}

		let envOverrides: Record<string, string> = {};
		try {
			envOverrides = parseEnvOverrides(args.env as string | string[] | undefined);
		} catch (err) {
			failCli(err instanceof Error ? err.message : String(err));
		}

		const targetClient: ClientType | undefined =
			targetClients.length === 1 ? targetClients[0] : undefined;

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

		const resolvedConfig = applyServerEnv(server.config, envOverrides);

		if (isDryRun) {
			const plan =
				targetClients.length > 1
					? {
							serverName: server.name,
							targetClients: targetClients.flatMap(
								(c) => buildInstallPlan(server.name, resolvedConfig, c).targetClients,
							),
							placeholderEnvVars: findPlaceholderEnvVars(resolvedConfig),
						}
					: buildInstallPlan(server.name, resolvedConfig, targetClient);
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
				targetClient: targetClients.length > 0 ? targetClients.join(",") : undefined,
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
				runDirectInstall(serverName, { config: resolvedConfig }, targetClients, asJson);
			}
			return;
		}

		runDirectInstall(serverName, { config: resolvedConfig }, targetClients, asJson);
	},
});

function runDirectInstall(
	serverName: string,
	server: { config: ServerEntry },
	targetClients: ClientType[],
	asJson: boolean,
): void {
	const results =
		targetClients.length > 1
			? targetClients.flatMap((c) => installDirect(serverName, server.config, c))
			: installDirect(serverName, server.config, targetClients[0]);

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
