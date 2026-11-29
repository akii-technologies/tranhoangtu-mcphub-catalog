import fs from "node:fs";
import path from "node:path";
import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { exportClientConfigs } from "../core/config-portability.js";

const VALID_CLIENTS = getValidClientTypes();

export const exportCommand = defineCommand({
	meta: {
		name: "export",
		description:
			"Export configured MCP servers from detected AI clients as a portable JSON snapshot",
	},
	args: {
		client: {
			type: "string",
			description: `Export only one AI client (${VALID_CLIENTS.join(", ")})`,
		},
		output: {
			type: "string",
			alias: "o",
			description: "Write the JSON snapshot to a file instead of stdout",
		},
		json: {
			type: "boolean",
			description: "Print compact machine-readable JSON (implied when piping)",
			default: false,
		},
	},
	async run({ args }) {
		const client = args.client as ClientType | undefined;
		if (client && !VALID_CLIENTS.includes(client)) {
			const msg = `Unknown client "${client}". Valid options: ${VALID_CLIENTS.join(", ")}`;
			if (args.json) {
				console.log(JSON.stringify({ error: msg }, null, 2));
			} else {
				console.error(`${pc.red("✗")} ${msg}`);
			}
			process.exit(1);
		}

		const snapshot = exportClientConfigs(client);
		const serialized = `${JSON.stringify(snapshot, null, args.json ? 0 : 2)}\n`;

		if (args.output) {
			const targetPath = path.resolve(args.output);
			fs.mkdirSync(path.dirname(targetPath), { recursive: true });
			fs.writeFileSync(targetPath, serialized, "utf-8");
			if (args.json) {
				console.log(serialized.trim());
			} else {
				console.log(
					`\n${pc.green("✓")} Exported ${pc.bold(String(snapshot.serverCount))} servers from ${Object.keys(snapshot.clients).length} client(s) to ${pc.cyan(targetPath)}\n`,
				);
			}
			return;
		}

		process.stdout.write(serialized);
	},
});
