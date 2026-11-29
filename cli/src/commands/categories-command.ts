import { defineCommand } from "citty";
import pc from "picocolors";
import type { RegistryServer } from "../clients/types.js";
import { listAllServers } from "../core/registry-loader.js";

export interface CategorySummary {
	category: string;
	total: number;
	verified: number;
	servers: string[];
}

/**
 * Aggregates server counts and names grouped by registry category.
 */
export function summarizeCategories(servers: RegistryServer[]): CategorySummary[] {
	const groups = new Map<string, RegistryServer[]>();
	for (const s of servers) {
		const cat = s.category || "other";
		const list = groups.get(cat);
		if (list) list.push(s);
		else groups.set(cat, [s]);
	}

	return Array.from(groups.entries())
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([category, items]) => ({
			category,
			total: items.length,
			verified: items.filter((s) => s.verified).length,
			servers: items.map((s) => s.name).sort((a, b) => a.localeCompare(b)),
		}));
}

export const categoriesCommand = defineCommand({
	meta: {
		name: "categories",
		description: "Summarize MCP server counts across registry categories",
	},
	args: {
		verified: {
			type: "boolean",
			description: "Count only verified servers",
			default: false,
		},
		json: {
			type: "boolean",
			description: "Output results as JSON",
			default: false,
		},
	},
	run({ args }) {
		const allServers = listAllServers();
		const scoped = args.verified ? allServers.filter((s) => s.verified) : allServers;
		const categories = summarizeCategories(scoped);

		if (args.json) {
			console.log(
				JSON.stringify(
					{
						totalCategories: categories.length,
						totalServers: scoped.length,
						categories,
					},
					null,
					2,
				),
			);
			return;
		}

		console.log(
			`\n${pc.bold("Registry Categories")} (${categories.length} categories, ${scoped.length} servers)\n`,
		);
		for (const c of categories) {
			const verBadge = pc.green(`${c.verified} verified`);
			console.log(
				`  ${pc.bold(pc.cyan(c.category.padEnd(18)))} ${String(c.total).padStart(2)} servers (${verBadge})  ${pc.dim(c.servers.slice(0, 5).join(", ") + (c.servers.length > 5 ? ", …" : ""))}`,
			);
		}
		console.log();
	},
});
