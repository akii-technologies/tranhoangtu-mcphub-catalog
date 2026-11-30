import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import {
	type AuditSeverity,
	parseAuditSeverity,
	runSecurityAudit,
	shouldFailAudit,
} from "../core/security-auditor.js";
import { logger } from "../utils/logger.js";
import { parseExportServerList } from "./export-command.js";
import { parseClientFilter } from "./install-command.js";

function formatScoreBadge(score: number): string {
	if (score >= 90) return pc.green(`${score}/100`);
	if (score >= 65) return pc.yellow(`${score}/100`);
	return pc.red(`${score}/100`);
}

function formatSeverityLabel(severity: AuditSeverity): string {
	if (severity === "high") return pc.red("HIGH");
	if (severity === "medium") return pc.yellow("MED");
	return pc.dim("LOW");
}

export const auditCommand = defineCommand({
	meta: {
		name: "audit",
		description:
			"Audit configured AI client MCP servers for plaintext secrets, insecure URLs, unpinned packages, and registry provenance",
	},
	args: {
		client: {
			type: "string",
			description: `Comma-separated client(s) to audit (${getValidClientTypes().join(", ")})`,
			alias: "c",
		},
		server: {
			type: "string",
			description: "Comma-separated server names to audit",
			alias: "s",
		},
		exclude: {
			type: "string",
			description: "Comma-separated server names to exclude from audit",
		},
		detected: {
			type: "boolean",
			description: "Only include AI clients detected on this machine",
			default: false,
		},
		"only-findings": {
			type: "boolean",
			description: "Only show servers that have at least one finding",
			default: false,
		},
		severity: {
			type: "string",
			description: "Minimum severity threshold to display (high|medium|low)",
		},
		"fail-on": {
			type: "string",
			description: "Exit with code 1 if any finding meets threshold (high|medium|low)",
		},
		json: {
			type: "boolean",
			description: "Output structured JSON security audit report",
			default: false,
		},
	},
	run({ args }) {
		const validClients = getValidClientTypes();
		const isJson = Boolean(args.json);

		let targetClients: ClientType[];
		let servers: string[];
		let excludeServers: string[];
		let minSeverity: AuditSeverity | undefined;
		let failOn: AuditSeverity | undefined;

		try {
			targetClients = parseClientFilter(args.client as string | undefined, validClients);
			servers = parseExportServerList(args.server as string | undefined);
			excludeServers = parseExportServerList(args.exclude as string | undefined);
			minSeverity = parseAuditSeverity(args.severity as string | undefined);
			failOn = parseAuditSeverity(
				(args["fail-on"] ?? (args as Record<string, unknown>).failOn) as string | undefined,
			);
		} catch (err) {
			const msg = err instanceof Error ? err.message : String(err);
			if (isJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				logger.error(msg);
			}
			process.exit(1);
		}

		const report = runSecurityAudit({
			clients: targetClients.length > 0 ? targetClients : undefined,
			servers,
			excludeServers,
			detectedOnly: Boolean(args.detected),
			onlyFindings: Boolean(
				args["only-findings"] ?? (args as Record<string, unknown>).onlyFindings,
			),
			minSeverity,
		});

		if (isJson) {
			console.log(JSON.stringify(report, null, 2));
			if (shouldFailAudit(report, failOn)) {
				process.exitCode = 1;
			}
			return;
		}

		console.log(
			`\n${pc.bold("mcphub audit")} — Security Score: ${formatScoreBadge(report.securityScore)}\n`,
		);
		for (const client of report.clients) {
			if (!client.detected) {
				console.log(`  ${pc.dim(client.displayName.padEnd(16))} [not found]`);
				continue;
			}
			console.log(`  ${pc.cyan(client.displayName.padEnd(16))} ${client.servers.length} server(s)`);
			for (const srv of client.servers) {
				const regTag = srv.verifiedInRegistry ? pc.green("verified") : pc.dim("custom");
				console.log(
					`    [${formatScoreBadge(srv.score)}] ${pc.bold(srv.name)} (${srv.transport}, ${regTag})`,
				);
				for (const f of srv.findings) {
					console.log(`      [${formatSeverityLabel(f.severity)}] ${f.message}`);
					console.log(`        ${pc.dim(`Fix: ${f.remediation}`)}`);
				}
			}
		}

		console.log(
			`\nSummary: ${report.totalServers} server(s) audited (${report.verifiedServers} verified, ${report.passedServers} clean) — ` +
				`high: ${report.counts.high}, medium: ${report.counts.medium}, low: ${report.counts.low}\n`,
		);

		if (shouldFailAudit(report, failOn)) {
			process.exitCode = 1;
		}
	},
});
