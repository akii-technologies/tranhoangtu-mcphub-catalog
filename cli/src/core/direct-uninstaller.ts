import {
  detectInstalledClients,
  getClientByType,
} from "../clients/client-detector.js";
import type { ClientHandler, ClientType } from "../clients/types.js";

export interface UninstallResult {
  client: ClientHandler;
  removed: boolean;
  error?: string;
}

/**
 * Removes a configured server entry from one or more AI client config files.
 */
export function uninstallDirect(
  serverName: string,
  targetClient?: ClientType
): UninstallResult[] {
  let clients: ClientHandler[];

  if (targetClient) {
    try {
      clients = [getClientByType(targetClient)];
    } catch (err) {
      return [
        {
          client: { type: targetClient, displayName: targetClient } as ClientHandler,
          removed: false,
          error: String(err),
        },
      ];
    }
  } else {
    clients = detectInstalledClients();
    if (clients.length === 0) {
      return [];
    }
  }

  const results: UninstallResult[] = [];
  for (const client of clients) {
    try {
      const existing = client.listServers();
      if (!Object.prototype.hasOwnProperty.call(existing, serverName)) {
        results.push({ client, removed: false });
        continue;
      }
      client.removeServer(serverName);
      results.push({ client, removed: true });
    } catch (err) {
      results.push({ client, removed: false, error: String(err) });
    }
  }

  return results;
}
