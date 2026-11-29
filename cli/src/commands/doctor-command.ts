import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType, ServerEntry } from "../clients/types.js";
import { logger } from "../utils/logger.js";

export type HealthSeverity = "healthy" | "warning" | "error";

export interface ServerDiagnostic {
	name: string;
	transport: "stdio" | "remote" | "invalid";
	status: HealthSeverity;
	issues: string[];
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
	let status: HealthSeverity = "healthy";
	let transport: ServerDiagnostic["transport"] = "invalid";

	if (entry.url) {
		transport = "remote";
		if (!/^https?:\/\//i.test(entry.url)) {
			issues.push(`Invalid remote URL protocol: "${entry.url}"`);
			status = "error";
		}
	} else if (entry.command) {
		transport = "stdio";
		if (!resolveCommandOnPath(entry.command)) {
			issues.push(`Command "${entry.command}" was not found on PATH`);
			status = "warning";
		}
	} else {
		issues.push("Missing both command and url fields");
		status = "error";
	}

	if (entry.env) {
		for (const [envKey, envVal] of Object.entries(entry.env)) {
			if (envVal.trim() === "" || PLACEHOLDER_RE.test(envVal.trim())) {
				issues.push(`Environment variable "${envKey}" appears unset or placeholder`);
				if (status === "healthy") status = "warning";
			}
		}
	}

	return { name, transport, status, issues };
}

/**
 * Audits detected AI client MCP configs, checking command resolvability,
 * remote URLs, and unset/placeholder environment variables.
 */
export function runDoctor(targetClient?: ClientType): DoctorReport {
	const types = targetClient ? [targetClient] : getValidClientTypes();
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
		const serverNames = Object.keys(rawServers).sort();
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

export const doctorCommand = defineCommand({
	meta: {
		name: "doctor",
		description:
			"Check AI client MCP configs for missing binaries, bad URLs, or placeholder env vars",
	},
	args: {
		client: {
			type: "string",
			description: `Check a specific client (${getValidClientTypes().join(", ")})`,
			alias: "c",
		},
		failOn: {
			type: "string",
			description: "Exit with code 1 when threshold is met (error|warning)",
		},
		json: {
			type: "boolean",
			description: "Output raw JSON report",
		},
	},
	run({ args }) {
		const validClients = getValidClientTypes();
		const targetClient = args.client as ClientType | undefined;

		let failOn: FailOnThreshold | undefined;
		try {
			failOn = validateFailOn(args.failOn);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (args.json) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		}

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

		const report = runDoctor(targetClient);
		if (args.json) {
			console.log(JSON.stringify(report, null, 2));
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
