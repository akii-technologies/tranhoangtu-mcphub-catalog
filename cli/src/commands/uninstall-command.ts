import { defineCommand } from "citty";
import pc from "picocolors";
import { getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { uninstallDirect } from "../core/direct-uninstaller.js";
import { logger } from "../utils/logger.js";

const VALID_CLIENTS: ClientType[] = getValidClientTypes();

export const uninstallCommand = defineCommand({
  meta: {
    name: "uninstall",
    description: "Remove an MCP server from AI client configs",
  },
  args: {
    server: {
      type: "positional",
      description: "Server name to remove",
      required: true,
    },
    client: {
      type: "string",
      description: `Target a specific client (${VALID_CLIENTS.join(", ")})`,
      alias: "c",
    },
  },
  run({ args }) {
    const serverName = args.server as string;
    const targetClient = args.client as ClientType | undefined;

    if (targetClient && !VALID_CLIENTS.includes(targetClient)) {
      logger.error(
        `Unknown client: ${pc.bold(targetClient)}. Valid options: ${VALID_CLIENTS.join(", ")}`
      );
      process.exit(1);
    }

    const results = uninstallDirect(serverName, targetClient);
    if (results.length === 0) {
      logger.warn("No AI client configs detected on this machine.");
      return;
    }

    let removedCount = 0;
    for (const r of results) {
      if (r.error) {
        logger.error(`  ${r.client.displayName}: ${r.error}`);
      } else if (r.removed) {
        logger.success(`  ${r.client.displayName}: removed ${pc.bold(serverName)}`);
        removedCount++;
      } else {
        logger.dim(`  ${r.client.displayName}: not installed`);
      }
    }

    if (removedCount === 0) {
      logger.warn(`Server "${serverName}" was not configured in any targeted client.`);
    }
  },
});
