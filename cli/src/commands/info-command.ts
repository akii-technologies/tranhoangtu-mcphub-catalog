import { defineCommand } from "citty";
import pc from "picocolors";
import type { RegistryServer, ServerEntry } from "../clients/types.js";
import { findServer, listAllBundles } from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";
import { escapeListMdCell, writeListOutputFile } from "./list-command.js";

/**
 * Builds a portable `.mcp.json` `{ mcpServers }` snippet for one registry server.
 */
export function buildMcpServerSnippet(server: RegistryServer): {
	mcpServers: Record<string, ServerEntry>;
} {
	return {
		mcpServers: {
			[server.name]: server.config,
		},
	};
}

/**
 * Returns deterministically sorted `[KEY, VALUE]` environment variable pairs for a server.
 */
export function getSortedServerEnvEntries(server: RegistryServer): Array<[string, string]> {
	return Object.entries(server.config.env ?? {}).sort(([a], [b]) => a.localeCompare(b));
}

/**
 * Formats a `# name (package)` + `KEY=VALUE` `.env` block for one server, or empty if no env vars exist.
 */
export function formatServerEnvBlock(server: RegistryServer, headingPrefix = ""): string {
	const entries = getSortedServerEnvEntries(server);
	if (entries.length === 0) {
		return "";
	}
	return [
		`# ${headingPrefix}${server.name} (${server.package})`,
		...entries.map(([key, value]) => `${key}=${value}`),
	].join("\n");
}

/**
 * Builds a `.env` template containing every environment variable required by one server.
 */
export function buildEnvTemplate(server: RegistryServer): string {
	const block = formatServerEnvBlock(server, ".env template for ");
	if (!block) {
		return `# No environment variables required for ${server.name}\n`;
	}
	return `${block}\n`;
}

/**
 * Builds a compact summary object for `mcphub info --json --summary-only`.
 */
export function summarizeServerInfo(server: RegistryServer, bundles: string[]) {
	return {
		name: server.name,
		package: server.package,
		category: server.category,
		source: server.source,
		verified: server.verified,
		author: server.author,
		bundles,
		description: server.description,
	};
}

/**
 * Formats detailed registry server metadata as GitHub-Flavored Markdown.
 */
export function formatServerInfoMarkdown(
	server: RegistryServer,
	bundles: string[],
	options: { summaryOnly?: boolean } = {},
): string {
	const lines: string[] = [
		`## MCP Server: \`${escapeListMdCell(server.name)}\``,
		"",
		`- **Package:** \`${escapeListMdCell(server.package)}\``,
		`- **Category:** \`${escapeListMdCell(server.category)}\``,
		`- **Source:** \`${escapeListMdCell(server.source)}\``,
		`- **Verified:** ${server.verified ? "yes" : "no"}`,
		`- **Author:** ${escapeListMdCell(server.author)}`,
		`- **Bundles:** ${bundles.length > 0 ? bundles.map((b) => `\`${escapeListMdCell(b)}\``).join(", ") : "none"}`,
		`- **Description:** ${escapeListMdCell(server.description)}`,
		"",
	];

	if (options.summaryOnly) {
		return `${lines.join("\n")}\n`;
	}

	const tags = server.tags ?? [];
	const envKeys = getSortedServerEnvEntries(server).map(([k]) => k);
	lines.push(
		"| Property | Value |",
		"|---|---|",
		`| Tags | ${tags.length > 0 ? tags.map((t) => `\`${escapeListMdCell(t)}\``).join(", ") : "none"} |`,
		`| Env Keys | ${envKeys.length > 0 ? envKeys.map((k) => `\`${escapeListMdCell(k)}\``).join(", ") : "none"} |`,
		`| Repository | ${server.links?.repo ? escapeListMdCell(server.links.repo) : "—"} |`,
		`| Docs | ${server.links?.docs ? escapeListMdCell(server.links.docs) : "—"} |`,
		"",
		"### `.mcp.json` Configuration",
		"",
		"```json",
		JSON.stringify(buildMcpServerSnippet(server), null, 2),
		"```",
		"",
	);

	return `${lines.join("\n")}\n`;
}

export const infoCommand = defineCommand({
	meta: {
		name: "info",
		description: "Show details for a specific MCP server",
	},
	args: {
		server: {
			type: "positional",
			description: "Server name",
			required: true,
		},
		"mcp-config": {
			type: "boolean",
			description: "Output ready-to-paste .mcp.json snippet for this server",
			default: false,
		},
		"env-template": {
			type: "boolean",
			description: "Output a .env template for required environment variables",
			default: false,
		},
		markdown: {
			type: "boolean",
			description: "Output server details as GitHub-Flavored Markdown",
			default: false,
		},
		output: {
			type: "string",
			alias: "o",
			description: "Write formatted output to a file path",
		},
		"summary-only": {
			type: "boolean",
			description: "Omit verbose config/tag tables in JSON or Markdown output",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output raw JSON",
		},
	},
	run({ args }) {
		const name = args.server as string;
		const asMcpConfig = Boolean(args["mcp-config"] ?? (args as Record<string, unknown>).mcpConfig);
		const asEnvTemplate = Boolean(
			args["env-template"] ?? (args as Record<string, unknown>).envTemplate,
		);
		const asJson = Boolean(args.json);
		const asMarkdown = Boolean(args.markdown);
		const summaryOnly = Boolean(args["summary-only"]);
		const outputPath = typeof args.output === "string" ? args.output : undefined;

		if (asJson && asMarkdown) {
			logger.error("Cannot combine --json and --markdown. Choose one output format.");
			process.exit(1);
			return;
		}

		const server = findServer(name);

		if (!server) {
			if (asJson || asMcpConfig) {
				const errPayload = JSON.stringify({ error: "Server not found", server: name }, null, 2);
				if (outputPath) writeListOutputFile(outputPath, errPayload);
				else console.log(errPayload);
			} else {
				logger.error(`Server not found: ${pc.bold(name)}`);
				logger.dim(`Run ${pc.bold("mcphub search <query>")} to find servers.`);
			}
			process.exit(1);
			return; // unreachable — narrows server to RegistryServer for TS
		}

		const bundles = listAllBundles()
			.filter((b) => b.servers.includes(server.name))
			.map((b) => b.name);

		if (asMcpConfig) {
			const payload = JSON.stringify(buildMcpServerSnippet(server), null, 2);
			if (outputPath) {
				const saved = writeListOutputFile(outputPath, payload);
				logger.info(`Wrote server snippet to ${saved}`);
			} else {
				console.log(payload);
			}
			return;
		}

		if (asEnvTemplate) {
			const env = server.config.env ?? {};
			const template = buildEnvTemplate(server);
			const content = asJson
				? JSON.stringify(
						{
							server: server.name,
							env,
							keys: Object.keys(env).sort(),
							template,
						},
						null,
						2,
					)
				: template;
			if (outputPath) {
				const saved = writeListOutputFile(outputPath, content);
				if (!asJson) logger.info(`Wrote .env template to ${saved}`);
			} else if (asJson) {
				console.log(content);
			} else {
				process.stdout.write(content);
			}
			return;
		}

		if (asMarkdown) {
			const md = formatServerInfoMarkdown(server, bundles, { summaryOnly });
			if (outputPath) {
				const saved = writeListOutputFile(outputPath, md);
				logger.info(`Wrote Markdown server info to ${saved}`);
			} else {
				process.stdout.write(md);
			}
			return;
		}

		if (asJson) {
			const payload = JSON.stringify(
				summaryOnly ? summarizeServerInfo(server, bundles) : server,
				null,
				2,
			);
			if (outputPath) {
				writeListOutputFile(outputPath, payload);
			} else {
				console.log(payload);
			}
			return;
		}

		const verified = server.verified ? pc.green("✔ verified") : pc.dim("community");

		console.log();
		console.log(`  ${pc.bold(pc.cyan(server.name))}  ${verified}`);
		console.log(`  ${server.description}`);
		console.log();
		console.log(`  ${pc.bold("Package:")}   ${server.package}`);
		console.log(`  ${pc.bold("Category:")}  ${server.category}`);
		console.log(`  ${pc.bold("Author:")}    ${server.author}`);

		if (server.tags && server.tags.length > 0) {
			console.log(`  ${pc.bold("Tags:")}      ${server.tags.join(", ")}`);
		}

		if (bundles.length > 0) {
			console.log(`  ${pc.bold("Bundles:")}   ${bundles.join(", ")}`);
		}

		if (server.links?.repo) {
			console.log(`  ${pc.bold("Repo:")}      ${pc.dim(server.links.repo)}`);
		}

		// Config preview
		console.log();
		console.log(`  ${pc.bold("Config:")}`);
		if (server.config.command) {
			const cmdLine = [server.config.command, ...(server.config.args ?? [])].join(" ");
			console.log(`    ${pc.dim("command:")} ${cmdLine}`);
		}
		if (server.config.url) {
			console.log(`    ${pc.dim("url:")} ${server.config.url}`);
		}

		const envKeys = Object.keys(server.config.env ?? {});
		if (envKeys.length > 0) {
			console.log(`    ${pc.dim("env:")} ${envKeys.join(", ")}`);
		}

		console.log();
		console.log(
			pc.dim(
				`  Run ${pc.bold(`mcphub install ${server.name}`)} to add this server to your AI clients.\n`,
			),
		);
	},
});
