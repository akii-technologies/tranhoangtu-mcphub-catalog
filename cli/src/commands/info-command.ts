import { defineCommand } from "citty";
import pc from "picocolors";
import type { RegistryServer, ServerEntry } from "../clients/types.js";
import { findServer, listAllBundles } from "../core/registry-loader.js";
import { logger } from "../utils/logger.js";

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
		const server = findServer(name);

		if (!server) {
			if (args.json || asMcpConfig) {
				console.log(JSON.stringify({ error: "Server not found", server: name }, null, 2));
			} else {
				logger.error(`Server not found: ${pc.bold(name)}`);
				logger.dim(`Run ${pc.bold("mcphub search <query>")} to find servers.`);
			}
			process.exit(1);
			return; // unreachable — narrows server to RegistryServer for TS
		}

		if (asMcpConfig) {
			console.log(JSON.stringify(buildMcpServerSnippet(server), null, 2));
			return;
		}

		if (asEnvTemplate) {
			const env = server.config.env ?? {};
			const template = buildEnvTemplate(server);
			if (args.json) {
				console.log(
					JSON.stringify(
						{
							server: server.name,
							env,
							keys: Object.keys(env).sort(),
							template,
						},
						null,
						2,
					),
				);
			} else {
				process.stdout.write(template);
			}
			return;
		}

		if (args.json) {
			console.log(JSON.stringify(server, null, 2));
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

		const bundles = listAllBundles()
			.filter((b) => b.servers.includes(server.name))
			.map((b) => b.name);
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
