import { defineCommand } from "citty";
import pc from "picocolors";
import {
  getClientByType,
  getValidClientTypes,
} from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";
import { logger } from "../utils/logger.js";

export interface ClientStatusEntry {
  client: ClientType;
  displayName: string;
  detected: boolean;
  servers: string[];
}

/**
 * Inspects installed AI clients and returns configured MCP server names per client.
 */
export function inspectClientStatus(
  targetClient?: ClientType
): ClientStatusEntry[] {
  const types = targetClient ? [targetClient] : getValidClientTypes();
  return types.map((clientType) => {
    const handler = getClientByType(clientType);
    const detected = handler.isInstalled();
    const servers = detected ? Object.keys(handler.listServers()).sort() : [];
    return {
      client: handler.type,
      displayName: handler.displayName,
      detected,
      servers,
    };
  });
}

export const statusCommand = defineCommand({
  meta: {
    name: "status",
    description: "Inspect detected AI clients and installed MCP servers",
  },
  args: {
    client: {
      type: "string",
      description: `Inspect a specific client (${getValidClientTypes().join(", ")})`,
      alias: "c",
    },
    json: {
      type: "boolean",
      description: "Output raw JSON",
    },
  },
  run({ args }) {
    const validClients = getValidClientTypes();
    const targetClient = args.client as ClientType | undefined;

    if (targetClient && !validClients.includes(targetClient)) {
      if (args.json) {
        console.log(
          JSON.stringify(
            { error: `Unknown client: ${targetClient}`, validClients },
            null,
            2
          )
        );
      } else {
        logger.error(
          `Unknown client: ${pc.bold(targetClient)}. Valid options: ${validClients.join(", ")}`
        );
      }
      process.exit(1);
    }

    const entries = inspectClientStatus(targetClient);
    if (args.json) {
      console.log(JSON.stringify(entries, null, 2));
      return;
    }

    logger.bold(`\n${pc.bold("AI Client MCP Status")}\n`);
    for (const entry of entries) {
      const badge = entry.detected ? pc.green("detected") : pc.dim("not found");
      const count = entry.servers.length;
      console.log(`  ${pc.cyan(entry.displayName.padEnd(16))} [${badge}]  ${count} server(s)`);
      if (count > 0) {
        console.log(`    ${pc.dim(entry.servers.join(", "))}`);
      }
    }
    console.log();
  },
});
