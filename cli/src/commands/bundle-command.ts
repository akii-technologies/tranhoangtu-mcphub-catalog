/**
 * bundle-command.ts
 * CLI subcommand: mcphub bundle <list|show|install>
 * Manages curated server bundles — grouped collections by use case.
 */

import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { buildInstallPlan, installDirect } from "../core/direct-installer.js";
import { delegateToMcpman, isMcpmanInstalled } from "../core/mcpman-bridge.js";
import {
	findBundle,
	findServer,
	listAllBundles,
	resolveBundleServers,
} from "../core/registry-loader.js";

const VALID_CLIENTS = getValidClientTypes();

const listCmd = defineCommand({
	meta: { name: "list", description: "List all available bundles" },
	args: {
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
	},
	async run({ args }) {
		const bundles = listAllBundles();
		if (args.json) {
			console.log(
				JSON.stringify(
					{
						total: bundles.length,
						bundles,
					},
					null,
					2,
				),
			);
			return;
		}
		if (bundles.length === 0) {
			console.log(pc.dim("  No bundles available."));
			return;
		}

		console.log(`\n${pc.bold("Available Bundles")} (${bundles.length})\n`);
		for (const b of bundles) {
			console.log(`  ${pc.bold(pc.cyan(b.name))}  ${pc.dim(`(${b.servers.length} servers)`)}`);
			console.log(`    ${b.description}`);
		}
		console.log();
	},
});

const showCmd = defineCommand({
	meta: { name: "show", description: "Show bundle contents" },
	args: {
		name: {
			type: "positional",
			description: "Bundle name",
			required: true,
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
	},
	async run({ args }) {
		const bundle = findBundle(args.name);
		if (!bundle) {
			console.error(`${pc.red("✗")} Bundle "${args.name}" not found.`);
			console.log(pc.dim("  Run 'mcphub bundle list' to see available bundles."));
			process.exit(1);
		}

		const servers = resolveBundleServers(bundle);
		if (args.json) {
			const resolvedNames = new Set(servers.map((s) => s.name));
			console.log(
				JSON.stringify(
					{
						...bundle,
						resolvedServers: servers,
						unresolvedServers: bundle.servers.filter((id) => !resolvedNames.has(id)),
					},
					null,
					2,
				),
			);
			return;
		}

		console.log(`\n${pc.bold(pc.cyan(bundle.name))} — ${bundle.description}\n`);
		console.log(`  ${pc.bold("Servers")} (${servers.length}):\n`);

		for (const s of servers) {
			const verified = s.verified ? pc.green(" ✔") : "";
			console.log(`    ${pc.cyan(s.name)}${verified}  ${pc.dim(s.description)}`);
		}

		// Show required env vars
		const envVars = new Map<string, string[]>();
		for (const s of servers) {
			const env = s.config.env ?? {};
			for (const key of Object.keys(env)) {
				if (!envVars.has(key)) envVars.set(key, []);
				envVars.get(key)?.push(s.name);
			}
		}
		if (envVars.size > 0) {
			console.log(`\n  ${pc.bold("Required Environment Variables")}:\n`);
			for (const [key, usedBy] of envVars) {
				console.log(`    ${pc.yellow(key)}  ${pc.dim(`(${usedBy.join(", ")})`)}`);
			}
		}

		console.log(`\n  ${pc.dim("Run:")} mcphub bundle install ${bundle.name}\n`);
	},
});

const installCmd = defineCommand({
	meta: { name: "install", description: "Install all servers in a bundle" },
	args: {
		name: {
			type: "positional",
			description: "Bundle name",
			required: true,
		},
		client: {
			type: "string",
			description: `Target client (${VALID_CLIENTS.join(", ")})`,
		},
		exclude: {
			type: "string",
			description: "Comma-separated server names to skip",
		},
		"dry-run": {
			type: "boolean",
			description: "Preview planned config changes without writing files",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
	},
	async run({ args }) {
		const targetClient = args.client as ClientType | undefined;
		const isDryRun = Boolean(args["dry-run"] ?? (args as Record<string, unknown>).dryRun);
		const asJson = Boolean(args.json);

		if (targetClient && !VALID_CLIENTS.includes(targetClient)) {
			const msg = `Unknown client "${targetClient}". Valid options: ${VALID_CLIENTS.join(", ")}`;
			if (asJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				console.error(`${pc.red("✗")} ${msg}`);
			}
			process.exit(1);
		}

		const bundle = findBundle(args.name);
		if (!bundle) {
			const msg = `Bundle "${args.name}" not found.`;
			if (asJson) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				console.error(`${pc.red("✗")} ${msg}`);
			}
			process.exit(1);
		}

		const excludeSet = new Set(
			args.exclude ? (args.exclude as string).split(",").map((s) => s.trim()) : [],
		);

		const serverNames = bundle.servers.filter((s) => !excludeSet.has(s));

		if (isDryRun) {
			const plans = serverNames.map((name) => {
				const server = findServer(name);
				if (!server) {
					return { name, found: false as const, error: "Not found in registry" };
				}
				return {
					name,
					found: true as const,
					...buildInstallPlan(name, server.config, targetClient),
				};
			});
			if (asJson) {
				console.log(
					JSON.stringify(
						{
							dryRun: true,
							bundle: bundle.name,
							servers: plans,
						},
						null,
						2,
					),
				);
				return;
			}

			console.log(
				`\n${pc.bold("[dry-run] Planned bundle install:")} ${pc.cyan(bundle.name)} (${serverNames.length} servers)\n`,
			);
			for (const p of plans) {
				if (!p.found) {
					console.log(`  ${pc.red("✗")} ${p.name}: ${pc.dim(p.error ?? "not found")}`);
					continue;
				}
				const targets =
					p.targetClients.length > 0
						? p.targetClients.map((t) => `${t.clientType}:${t.action}`).join(", ")
						: "no detected clients";
				console.log(`  ${pc.cyan(p.name)} → ${targets}`);
			}
			console.log(pc.dim("\n  No config files were modified.\n"));
			return;
		}

		if (!asJson) {
			console.log(
				`\n${pc.bold("Installing bundle:")} ${pc.cyan(bundle.name)} (${serverNames.length} servers)\n`,
			);
		}

		const results: { name: string; ok: boolean; error?: string }[] = [];

		for (const name of serverNames) {
			const server = findServer(name);
			if (!server) {
				results.push({ name, ok: false, error: "Not found in registry" });
				continue;
			}

			if (!asJson) {
				process.stdout.write(`  Installing ${pc.cyan(name)}... `);
			}
			try {
				// Try mcpman first unless a specific client is targeted or JSON output is requested
				const useMcpman = !targetClient && !asJson && isMcpmanInstalled();
				let ok = false;
				if (useMcpman) {
					ok = delegateToMcpman(server.package);
				}
				if (!useMcpman || !ok) {
					const installResults = installDirect(name, server.config, targetClient);
					ok = installResults.length > 0 && installResults.some((r) => r.success);
				}
				if (ok) {
					if (!asJson) console.log(pc.green("✓"));
					results.push({ name, ok: true });
				} else {
					if (!asJson) console.log(pc.red("✗"));
					results.push({ name, ok: false, error: "No clients installed or install failed" });
				}
			} catch (err) {
				if (!asJson) console.log(pc.red("✗"));
				results.push({ name, ok: false, error: String(err) });
			}
		}

		if (asJson) {
			console.log(
				JSON.stringify(
					{
						dryRun: false,
						bundle: bundle.name,
						passed: results.filter((r) => r.ok).length,
						failed: results.filter((r) => !r.ok).length,
						results,
					},
					null,
					2,
				),
			);
			return;
		}

		// Summary
		const passed = results.filter((r) => r.ok).length;
		const failed = results.filter((r) => !r.ok).length;
		console.log();
		console.log(
			`  ${pc.green(`${passed} installed`)}${failed > 0 ? `, ${pc.red(`${failed} failed`)}` : ""}`,
		);
		if (failed > 0) {
			for (const r of results.filter((r) => !r.ok)) {
				console.log(`    ${pc.red("✗")} ${r.name}: ${pc.dim(r.error ?? "unknown")}`);
			}
		}
		console.log();
	},
});

export const bundleCommand = defineCommand({
	meta: {
		name: "bundle",
		description: "Manage curated server bundles",
	},
	subCommands: {
		list: listCmd,
		show: showCmd,
		install: installCmd,
	},
});
