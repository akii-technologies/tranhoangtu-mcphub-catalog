import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import {
	type AuditReport,
	type AuditSeverity,
	formatAuditSarif,
	parseAuditSeverity,
	runSecurityAudit,
	shouldFailAudit,
} from "../core/security-auditor.js";
import { APP_VERSION } from "../utils/constants.js";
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
		sarif: {
			type: "boolean",
			description: "Output SARIF 2.1.0 report for GitHub Code Scanning",
			default: false,
		},
		output: {
			type: "string",
			description: "Write audit output to a file path",
			alias: "o",
		},
	},
	run({ args }) {
		const validClients = getValidClientTypes();
		const isJson = Boolean(args.json);
		const isSarif = Boolean(args.sarif);
		const outputPath = (args.output as string | undefined)?.trim() || undefined;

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
			if (isJson || isSarif) {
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

		const writeOutFile = (content: string): void => {
			if (!outputPath) return;
			const resolved = path.resolve(outputPath);
			fs.mkdirSync(path.dirname(resolved), { recursive: true });
			const normalized = content.endsWith("\n") ? content : `${content}\n`;
			fs.writeFileSync(resolved, normalized, "utf-8");
			logger.success(`Audit report written to ${outputPath}`);
		};

		if (isSarif) {
			const sarifPayload = `${JSON.stringify(formatAuditSarif(report, APP_VERSION), null, 2)}\n`;
			if (outputPath) {
				writeOutFile(sarifPayload);
			} else {
				process.stdout.write(sarifPayload);
			}
			if (shouldFailAudit(report, failOn)) {
				process.exitCode = 1;
			}
			return;
		}

		if (isJson) {
			const jsonPayload = `${JSON.stringify(report, null, 2)}\n`;
			if (outputPath) {
				writeOutFile(jsonPayload);
			} else {
				process.stdout.write(jsonPayload);
			}
			if (shouldFailAudit(report, failOn)) {
				process.exitCode = 1;
			}
			return;
		}

		if (outputPath) {
			const plainLines: string[] = [
				`mcphub audit v${APP_VERSION} — Security Score: ${report.securityScore}/100`,
			];
			for (const client of report.clients) {
				if (!client.detected) continue;
				for (const srv of client.servers) {
					plainLines.push(`${client.displayName}/${srv.name}: ${srv.score}/100`);
					for (const f of srv.findings) {
						plainLines.push(`  [${f.severity.toUpperCase()}] ${f.code}: ${f.message}`);
					}
				}
			}
			plainLines.push(
				`Summary: ${report.totalServers} server(s) (${report.verifiedServers} verified, ${report.passedServers} clean) — high: ${report.counts.high}, medium: ${report.counts.medium}, low: ${report.counts.low}`,
			);
			writeOutFile(plainLines.join("\n"));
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
