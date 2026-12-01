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
import { escapeListMdCell, writeListOutputFile } from "./list-command.js";

const VALID_CLIENTS: ClientType[] = getValidClientTypes();
const RESERVED_ENV_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface InstallSummary {
	server: string;
	package: string;
	dryRun: boolean;
	targetCount: number;
	succeededCount: number;
	failedCount: number;
	createCount: number;
	overwriteCount: number;
	placeholderEnvCount: number;
}

export type InstallReportInput =
	| {
			dryRun: true;
			server: string;
			package: string;
			targetClients: Array<{
				clientType: ClientType;
				displayName: string;
				detected?: boolean;
				action: "create" | "overwrite";
			}>;
			placeholderEnvVars: string[];
	  }
	| {
			dryRun: false;
			server: string;
			package: string;
			results: Array<{
				client: ClientType;
				displayName: string;
				success: boolean;
				error?: string;
			}>;
	  };

/**
 * Computes aggregate target, action, and outcome counts for `mcphub install`.
 */
export function summarizeInstallOutcome(report: InstallReportInput): InstallSummary {
	if (report.dryRun) {
		let createCount = 0;
		let overwriteCount = 0;
		for (const item of report.targetClients) {
			if (item.action === "overwrite") overwriteCount += 1;
			else createCount += 1;
		}
		return {
			server: report.server,
			package: report.package,
			dryRun: true,
			targetCount: report.targetClients.length,
			succeededCount: 0,
			failedCount: 0,
			createCount,
			overwriteCount,
			placeholderEnvCount: report.placeholderEnvVars.length,
		};
	}

	let succeededCount = 0;
	let failedCount = 0;
	for (const r of report.results) {
		if (r.success) succeededCount += 1;
		else failedCount += 1;
	}
	return {
		server: report.server,
		package: report.package,
		dryRun: false,
		targetCount: report.results.length,
		succeededCount,
		failedCount,
		createCount: 0,
		overwriteCount: 0,
		placeholderEnvCount: 0,
	};
}

/**
 * Formats an install plan or live install execution result as GitHub-Flavored Markdown.
 */
export function formatInstallMarkdown(
	report: InstallReportInput,
	options: { summaryOnly?: boolean } = {},
): string {
	const summary = summarizeInstallOutcome(report);
	const lines: string[] = [
		report.dryRun ? "## mcphub Install Plan (Dry Run)" : "## mcphub Install Report",
		"",
		`- **Server:** \`${escapeListMdCell(summary.server)}\``,
		`- **Package:** \`${escapeListMdCell(summary.package)}\``,
		`- **Mode:** \`${summary.dryRun ? "dry-run" : "apply"}\``,
		`- **Targets:** \`${summary.targetCount}\``,
	];

	if (report.dryRun) {
		lines.push(
			`- **Actions:** \`${summary.createCount}\` create, \`${summary.overwriteCount}\` overwrite`,
			`- **Placeholder Env Vars:** \`${summary.placeholderEnvCount}\``,
		);
	} else {
		lines.push(
			`- **Succeeded:** \`${summary.succeededCount}\``,
			`- **Failed:** \`${summary.failedCount}\``,
		);
	}
	lines.push("");

	if (options.summaryOnly) {
		return `${lines.join("\n")}\n`;
	}

	if (report.dryRun) {
		if (report.targetClients.length === 0) {
			lines.push("_No target AI clients detected or selected._", "");
			return `${lines.join("\n")}\n`;
		}
		lines.push("| Client | Type | Action | Detected |", "|---|---|---|---|");
		for (const item of report.targetClients) {
			lines.push(
				`| ${escapeListMdCell(item.displayName)} | \`${escapeListMdCell(item.clientType)}\` | \`${item.action}\` | ${item.detected ? "yes" : "no"} |`,
			);
		}
		if (report.placeholderEnvVars.length > 0) {
			lines.push(
				"",
				`> **Placeholder Env Vars:** ${report.placeholderEnvVars.map((v) => `\`${escapeListMdCell(v)}\``).join(", ")}`,
			);
		}
		lines.push("");
		return `${lines.join("\n")}\n`;
	}

	if (report.results.length === 0) {
		lines.push("_No target AI clients detected or selected._", "");
		return `${lines.join("\n")}\n`;
	}

	lines.push("| Client | Type | Status | Error |", "|---|---|---|---|");
	for (const item of report.results) {
		const status = item.success ? "installed" : "failed";
		const errText = item.error ? escapeListMdCell(item.error) : "—";
		lines.push(
			`| ${escapeListMdCell(item.displayName)} | \`${escapeListMdCell(item.client)}\` | \`${status}\` | ${errText} |`,
		);
	}
	lines.push("");
	return `${lines.join("\n")}\n`;
}

/**
 * Writes an install report payload to disk, creating missing parent directories if needed.
 */
export function writeInstallOutputFile(outputPath: string, content: string): string {
	return writeListOutputFile(outputPath, content);
}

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
		markdown: {
			type: "boolean",
			description: "Output install plan or result as Markdown",
			default: false,
		},
		output: {
			type: "string",
			alias: "o",
			description: "Write install report output to a file",
		},
		"summary-only": {
			type: "boolean",
			description: "Emit only aggregate target and status counts",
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
		const asMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(
			args["summary-only"] ?? (args as Record<string, unknown>).summaryOnly,
		);
		const outputPath =
			typeof args.output === "string" ? args.output.trim() || undefined : undefined;

		const failCli = (msg: string): never => {
			if (asJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		};

		if (asJson && asMarkdown) {
			failCli("Cannot combine --json and --markdown.");
		}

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

		const server = findServer(serverName);
		if (!server) {
			if (asJson) {
				console.log(JSON.stringify({ error: `Server not found: ${serverName}` }, null, 2));
			} else {
				logger.error(`Server not found: ${pc.bold(serverName)}`);
				logger.dim(`Run ${pc.bold("mcphub search <query>")} to find servers.`);
			}
			process.exit(1);
			return;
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

			const reportPayload: InstallReportInput = {
				dryRun: true,
				server: server.name,
				package: server.package,
				targetClients: plan.targetClients.map((item) => ({
					clientType: item.clientType,
					displayName: item.displayName,
					detected: item.detected,
					action: item.action,
				})),
				placeholderEnvVars: plan.placeholderEnvVars,
			};

			if (asMarkdown) {
				const md = formatInstallMarkdown(reportPayload, { summaryOnly });
				if (outputPath) {
					const written = writeInstallOutputFile(outputPath, md);
					console.log(
						`\n${pc.green("✓")} Install Markdown report written to ${pc.cyan(written)}\n`,
					);
				} else {
					process.stdout.write(md);
				}
				return;
			}

			if (asJson) {
				const jsonOut = JSON.stringify(
					summaryOnly
						? summarizeInstallOutcome(reportPayload)
						: { dryRun: true, server: server.name, package: server.package, ...plan },
					null,
					2,
				);
				if (outputPath) {
					writeInstallOutputFile(outputPath, jsonOut);
				}
				console.log(jsonOut);
				return;
			}

			if (summaryOnly || outputPath) {
				const content = formatInstallMarkdown(reportPayload, { summaryOnly });
				if (outputPath) {
					const written = writeInstallOutputFile(outputPath, content);
					console.log(`\n${pc.green("✓")} Install plan written to ${pc.cyan(written)}\n`);
					return;
				}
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

		if (!asJson && !asMarkdown) {
			logger.info(`Installing ${pc.bold(server.name)} (${server.package})…`);
		}

		if (
			shouldDelegateToMcpman({
				targetClient: targetClients.length > 0 ? targetClients.join(",") : undefined,
				asJson: asJson || asMarkdown || Boolean(outputPath),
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
				runDirectInstall(serverName, server.package, { config: resolvedConfig }, targetClients, {
					asJson,
					asMarkdown,
					summaryOnly,
					outputPath,
				});
			}
			return;
		}

		runDirectInstall(serverName, server.package, { config: resolvedConfig }, targetClients, {
			asJson,
			asMarkdown,
			summaryOnly,
			outputPath,
		});
	},
});

function runDirectInstall(
	serverName: string,
	serverPackage: string,
	server: { config: ServerEntry },
	targetClients: ClientType[],
	opts: {
		asJson: boolean;
		asMarkdown: boolean;
		summaryOnly: boolean;
		outputPath?: string;
	},
): void {
	const results =
		targetClients.length > 1
			? targetClients.flatMap((c) => installDirect(serverName, server.config, c))
			: installDirect(serverName, server.config, targetClients[0]);

	const reportPayload: InstallReportInput = {
		dryRun: false,
		server: serverName,
		package: serverPackage,
		results: results.map((r) => ({
			client: r.client.type,
			displayName: r.client.displayName,
			success: r.success,
			...(r.error ? { error: r.error } : {}),
		})),
	};

	if (opts.asMarkdown) {
		const md = formatInstallMarkdown(reportPayload, { summaryOnly: opts.summaryOnly });
		if (opts.outputPath) {
			const written = writeInstallOutputFile(opts.outputPath, md);
			console.log(`\n${pc.green("✓")} Install Markdown report written to ${pc.cyan(written)}\n`);
		} else {
			process.stdout.write(md);
		}
		return;
	}

	if (opts.asJson) {
		const jsonOut = JSON.stringify(
			opts.summaryOnly ? summarizeInstallOutcome(reportPayload) : reportPayload,
			null,
			2,
		);
		if (opts.outputPath) {
			writeInstallOutputFile(opts.outputPath, jsonOut);
		}
		console.log(jsonOut);
		return;
	}

	if (opts.outputPath) {
		const md = formatInstallMarkdown(reportPayload, { summaryOnly: opts.summaryOnly });
		const written = writeInstallOutputFile(opts.outputPath, md);
		console.log(`\n${pc.green("✓")} Install report written to ${pc.cyan(written)}\n`);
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
