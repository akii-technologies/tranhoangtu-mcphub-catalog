import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType, ServerEntry } from "../clients/types.js";
import { looksLikeHardcodedSecret } from "../core/security-auditor.js";
import { logger } from "../utils/logger.js";
import { parseExportServerList } from "./export-command.js";
import { parseClientFilter } from "./install-command.js";

export type HealthSeverity = "healthy" | "warning" | "error";

export interface ServerDiagnostic {
	name: string;
	transport: "stdio" | "remote" | "invalid";
	status: HealthSeverity;
	issues: string[];
	fixes: string[];
}

export interface ClientDiagnostic {
	client: ClientType;
	displayName: string;
	detected: boolean;
	servers: ServerDiagnostic[];
}

export interface DoctorReport {
	checkedClients: number;
	detectedClients: number;
	totalServers: number;
	healthy: number;
	warnings: number;
	errors: number;
	clients: ClientDiagnostic[];
}

const PLACEHOLDER_RE = /^(<[^>]+>|YOUR_[A-Z0-9_]+|changeme|placeholder)$/i;

function resolveCommandOnPath(command: string): boolean {
	if (!command.trim()) return false;
	if (command.includes("/") || command.includes("\\")) {
		return fs.existsSync(command);
	}
	const envPath = process.env.PATH ?? "";
	const dirs = envPath.split(path.delimiter).filter(Boolean);
	const extensions =
		process.platform === "win32"
			? (process.env.PATHEXT ?? ".EXE;.CMD;.BAT;.COM").split(";").filter(Boolean)
			: [""];

	for (const dir of dirs) {
		const direct = path.join(dir, command);
		if (fs.existsSync(direct)) return true;
		if (process.platform === "win32") {
			for (const ext of extensions) {
				if (fs.existsSync(path.join(dir, `${command}${ext.toLowerCase()}`))) {
					return true;
				}
				if (fs.existsSync(path.join(dir, `${command}${ext}`))) {
					return true;
				}
			}
		}
	}
	return false;
}

function diagnoseServer(name: string, entry: ServerEntry): ServerDiagnostic {
	const issues: string[] = [];
	const fixes: string[] = [];
	let status: HealthSeverity = "healthy";
	let transport: ServerDiagnostic["transport"] = "invalid";

	if (entry.url) {
		transport = "remote";
		if (!/^https?:\/\//i.test(entry.url)) {
			issues.push(`Invalid remote URL protocol: "${entry.url}"`);
			fixes.push("Use an http:// or https:// remote MCP endpoint URL");
			status = "error";
		}
	} else if (entry.command) {
		transport = "stdio";
		if (!resolveCommandOnPath(entry.command)) {
			issues.push(`Command "${entry.command}" was not found on PATH`);
			fixes.push(`Install "${entry.command}" or add its directory to PATH`);
			status = "warning";
		}
	} else {
		issues.push("Missing both command and url fields");
		fixes.push('Specify either "command" (stdio) or "url" (remote HTTP/SSE) in server config');
		status = "error";
	}

	if (entry.env) {
		for (const [envKey, envVal] of Object.entries(entry.env)) {
			const trimmed = envVal.trim();
			if (trimmed === "" || PLACEHOLDER_RE.test(trimmed)) {
				issues.push(`Environment variable "${envKey}" appears unset or placeholder`);
				fixes.push(`Set environment variable "${envKey}" to a valid value in client config`);
				if (status === "healthy") status = "warning";
			} else if (looksLikeHardcodedSecret(trimmed)) {
				issues.push(`Environment variable "${envKey}" looks like a hardcoded plaintext secret`);
				fixes.push(
					`Replace literal value for "${envKey}" with a \${ENV_VAR} reference or run clawleak clean`,
				);
				if (status === "healthy") status = "warning";
			}
		}
	}

	return { name, transport, status, issues, fixes };
}

/**
 * Audits detected AI client MCP configs, checking command resolvability,
 * remote URLs, and unset/placeholder environment variables.
 */
export function runDoctor(
	targetClient?: ClientType | ClientType[],
	targetServer?: string,
): DoctorReport {
	const types = Array.isArray(targetClient)
		? targetClient.length > 0
			? targetClient
			: getValidClientTypes()
		: targetClient
			? [targetClient]
			: getValidClientTypes();
	const serverFilter = targetServer?.trim() || undefined;
	const clients: ClientDiagnostic[] = [];
	let detectedClients = 0;
	let totalServers = 0;
	let healthy = 0;
	let warnings = 0;
	let errors = 0;

	for (const clientType of types) {
		const handler = getClientByType(clientType);
		const detected = handler.isInstalled();
		if (detected) detectedClients += 1;

		const rawServers = detected ? handler.listServers() : {};
		const serverNames = Object.keys(rawServers)
			.filter((srvName) => !serverFilter || srvName === serverFilter)
			.sort();
		const servers = serverNames.map((srvName) => {
			const diag = diagnoseServer(srvName, rawServers[srvName] ?? {});
			totalServers += 1;
			if (diag.status === "healthy") healthy += 1;
			else if (diag.status === "warning") warnings += 1;
			else errors += 1;
			return diag;
		});

		clients.push({
			client: handler.type,
			displayName: handler.displayName,
			detected,
			servers,
		});
	}

	return {
		checkedClients: types.length,
		detectedClients,
		totalServers,
		healthy,
		warnings,
		errors,
		clients,
	};
}

export type DoctorTransportFilter = ServerDiagnostic["transport"];

/**
 * Validates the `--transport` CLI filter value for `mcphub doctor`.
 */
export function parseDoctorTransport(raw?: string): DoctorTransportFilter | undefined {
	if (!raw || raw.trim() === "") return undefined;
	const normalized = raw.trim().toLowerCase();
	if (normalized === "stdio" || normalized === "remote" || normalized === "invalid") {
		return normalized;
	}
	throw new Error(`Invalid --transport value "${raw}". Use "stdio", "remote", or "invalid".`);
}

/**
 * Filters a doctor report by detected clients, non-healthy status, and/or transport, recomputing totals.
 */
export function filterDoctorReport(
	report: DoctorReport,
	opts: {
		detectedOnly?: boolean;
		unhealthyOnly?: boolean;
		onlyErrors?: boolean;
		transport?: DoctorTransportFilter;
		excludeServers?: string[];
	} = {},
): DoctorReport {
	const excludeSet =
		opts.excludeServers && opts.excludeServers.length > 0
			? new Set(opts.excludeServers)
			: undefined;
	const clients: ClientDiagnostic[] = [];
	for (const client of report.clients) {
		if (opts.detectedOnly && !client.detected) continue;
		let servers = client.servers;
		if (excludeSet) {
			servers = servers.filter((s) => !excludeSet.has(s.name));
		}
		if (opts.transport) {
			servers = servers.filter((s) => s.transport === opts.transport);
		}
		if (opts.unhealthyOnly) {
			servers = servers.filter((s) => s.status !== "healthy");
		}
		if (opts.onlyErrors) {
			servers = servers.filter((s) => s.status === "error");
		}
		if (
			(opts.unhealthyOnly || opts.onlyErrors || opts.transport || excludeSet) &&
			servers.length === 0
		) {
			continue;
		}
		clients.push({ ...client, servers });
	}

	let totalServers = 0;
	let healthy = 0;
	let warnings = 0;
	let errors = 0;
	for (const c of clients) {
		for (const s of c.servers) {
			totalServers += 1;
			if (s.status === "healthy") healthy += 1;
			else if (s.status === "warning") warnings += 1;
			else errors += 1;
		}
	}

	return {
		checkedClients: clients.length,
		detectedClients: clients.filter((c) => c.detected).length,
		totalServers,
		healthy,
		warnings,
		errors,
		clients,
	};
}

export type FailOnThreshold = "error" | "warning";

/**
 * Validates the `--fail-on` CLI option value.
 */
export function validateFailOn(raw?: string): FailOnThreshold | undefined {
	if (!raw) return undefined;
	const normalized = raw.trim().toLowerCase();
	if (normalized === "error" || normalized === "warning") {
		return normalized;
	}
	throw new Error(`Invalid --fail-on value "${raw}". Use "error" or "warning".`);
}

/**
 * Evaluates whether the doctor report exceeds the requested failure threshold.
 */
export function shouldFailDoctor(report: DoctorReport, threshold?: FailOnThreshold): boolean {
	if (!threshold) return false;
	if (threshold === "error") return report.errors > 0;
	return report.errors > 0 || report.warnings > 0;
}

export interface DoctorMarkdownOptions {
	showFixHints?: boolean;
}

/**
 * Formats a DoctorReport as GitHub-Flavored Markdown for PR summaries and CI artifacts.
 */
export function formatDoctorMarkdown(
	report: DoctorReport,
	options: DoctorMarkdownOptions = {},
): string {
	const { showFixHints = false } = options;
	const lines: string[] = [
		"## mcphub Doctor Report",
		"",
		`- **Clients Detected:** \`${report.detectedClients}/${report.checkedClients}\``,
		`- **Servers Audited:** \`${report.totalServers}\` (\`${report.healthy}\` healthy, \`${report.warnings}\` warnings, \`${report.errors}\` errors)`,
		"",
	];

	const detected = report.clients.filter((client) => client.detected);
	if (detected.length === 0) {
		lines.push("No supported AI clients detected.", "");
		return lines.join("\n");
	}

	const rows = detected.flatMap((client) =>
		client.servers.map((server) => {
			const issueSummary = server.issues.length > 0 ? server.issues.join("; ") : "No issues";
			const fixSummary =
				showFixHints && server.fixes.length > 0 ? ` _(Hint: ${server.fixes.join("; ")})_` : "";
			return `| ${client.displayName} | \`${server.name}\` | \`${server.transport}\` | \`${server.status.toUpperCase()}\` | ${issueSummary}${fixSummary} |`;
		}),
	);

	if (rows.length === 0) {
		lines.push("Detected clients have zero configured servers matching the current filter.", "");
		return lines.join("\n");
	}

	lines.push("| Client | Server | Transport | Status | Details |");
	lines.push("|---|---|---|---|---|");
	lines.push(...rows, "");
	return lines.join("\n");
}

export const doctorCommand = defineCommand({
	meta: {
		name: "doctor",
		description:
			"Check AI client MCP configs for missing binaries, bad URLs, or placeholder env vars",
	},
	args: {
		client: {
			type: "string",
			description: `Comma-separated client(s) to check (${getValidClientTypes().join(", ")})`,
			alias: "c",
		},
		server: {
			type: "string",
			description: "Filter diagnostics to a single MCP server name",
			alias: "s",
		},
		exclude: {
			type: "string",
			description: "Comma-separated MCP server name(s) to exclude from diagnostics",
		},
		transport: {
			type: "string",
			description: "Filter diagnostics by server transport (stdio|remote|invalid)",
			alias: "t",
		},
		"fail-on": {
			type: "string",
			description: "Exit with code 1 when threshold is met (error|warning)",
		},
		"fix-hints": {
			type: "boolean",
			description: "Show actionable remediation hints for warnings and errors",
			default: false,
		},
		detected: {
			type: "boolean",
			description: "Only show AI clients detected on this machine",
			default: false,
		},
		unhealthy: {
			type: "boolean",
			description: "Only show servers with warnings or errors",
			default: false,
		},
		"only-errors": {
			type: "boolean",
			description: "Only show servers with error diagnostics",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output raw JSON report",
		},
		markdown: {
			type: "boolean",
			description: "Output Markdown report",
			default: false,
		},
		output: {
			type: "string",
			description: "Write --json or --markdown output to file",
			alias: "o",
		},
		"summary-only": {
			type: "boolean",
			description: "Print only the summary counts in text mode",
			default: false,
		},
	},
	run({ args }) {
		const validClients = getValidClientTypes();
		const targetServer = args.server as string | undefined;
		const rawFailOn = (args["fail-on"] ?? (args as Record<string, unknown>).failOn) as
			| string
			| undefined;
		const showFixHints = Boolean(args["fix-hints"] ?? (args as Record<string, unknown>).fixHints);
		const asMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(
			args["summary-only"] ?? (args as Record<string, unknown>).summaryOnly,
		);
		const outputPath = (args.output as string | undefined)?.trim();

		let failOn: FailOnThreshold | undefined;
		let targetClients: ClientType[];
		let transport: DoctorTransportFilter | undefined;
		let excludeServers: string[];
		try {
			failOn = validateFailOn(rawFailOn);
			targetClients = parseClientFilter(args.client as string | undefined, validClients);
			transport = parseDoctorTransport(args.transport as string | undefined);
			excludeServers = parseExportServerList(args.exclude as string | undefined);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (args.json) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		}

		const rawReport = runDoctor(targetClients.length > 0 ? targetClients : undefined, targetServer);
		const report = filterDoctorReport(rawReport, {
			detectedOnly: Boolean(args.detected),
			unhealthyOnly: Boolean(args.unhealthy),
			onlyErrors: Boolean(args["only-errors"] ?? (args as Record<string, unknown>).onlyErrors),
			transport,
			excludeServers,
		});
		if (args.json || asMarkdown) {
			const serialized = args.json
				? JSON.stringify(report, null, 2)
				: formatDoctorMarkdown(report, { showFixHints });
			if (outputPath) {
				fs.mkdirSync(path.dirname(path.resolve(outputPath)), { recursive: true });
				fs.writeFileSync(outputPath, `${serialized}\n`, "utf-8");
				logger.success(`Doctor report written to ${outputPath}`);
			} else {
				console.log(serialized);
			}
			if (shouldFailDoctor(report, failOn)) {
				process.exit(1);
			}
			return;
		}

		if (summaryOnly) {
			console.log(
				`Summary: ${report.detectedClients}/${report.checkedClients} clients detected, ` +
					`${report.healthy} healthy, ${report.warnings} warnings, ${report.errors} errors`,
			);
			if (shouldFailDoctor(report, failOn)) {
				process.exit(1);
			}
			return;
		}

		logger.bold(`\n${pc.bold("mcphub doctor")}\n`);
		for (const c of report.clients) {
			if (!c.detected) {
				console.log(`  ${pc.dim(c.displayName.padEnd(16))} [not found]`);
				continue;
			}
			console.log(`  ${pc.cyan(c.displayName.padEnd(16))} ${c.servers.length} server(s)`);
			for (const s of c.servers) {
				const icon =
					s.status === "healthy"
						? pc.green("OK")
						: s.status === "warning"
							? pc.yellow("WARN")
							: pc.red("ERR");
				console.log(`    [${icon}] ${s.name} (${s.transport})`);
				for (const issue of s.issues) {
					console.log(`      - ${issue}`);
				}
				if (showFixHints && s.fixes.length > 0) {
					for (const fix of s.fixes) {
						console.log(`      ${pc.dim(`Hint: ${fix}`)}`);
					}
				}
			}
		}
		console.log(
			`\nSummary: ${report.detectedClients}/${report.checkedClients} clients detected, ` +
				`${report.healthy} healthy, ${report.warnings} warnings, ${report.errors} errors\n`,
		);
		if (shouldFailDoctor(report, failOn)) {
			process.exit(1);
		}
	},
});
