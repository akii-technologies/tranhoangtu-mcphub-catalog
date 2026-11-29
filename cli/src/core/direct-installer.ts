import { detectInstalledClients, getClientByType } from "../clients/client-detector.js";
import type { ClientHandler, ClientType, ServerEntry } from "../clients/types.js";
import { logger } from "../utils/logger.js";

export interface InstallResult {
	client: ClientHandler;
	success: boolean;
	error?: string;
}

export interface InstallPreviewItem {
	clientType: ClientType;
	displayName: string;
	detected: boolean;
	action: "create" | "overwrite";
	existingEntry?: ServerEntry;
	proposedEntry: ServerEntry;
}

export interface InstallPlan {
	serverName: string;
	targetClients: InstallPreviewItem[];
	placeholderEnvVars: string[];
}

function resolveTargetClients(targetClient?: ClientType): {
	clients: ClientHandler[];
	error?: string;
} {
	if (targetClient) {
		try {
			return { clients: [getClientByType(targetClient)] };
		} catch (err) {
			return { clients: [], error: String(err) };
		}
	}
	const clients = detectInstalledClients();
	return { clients };
}

export function findPlaceholderEnvVars(entry: ServerEntry): string[] {
	const env = entry.env ?? {};
	const placeholders: string[] = [];
	for (const [key, value] of Object.entries(env)) {
		if (/^<.*>$|^YOUR_|_HERE$|^$/i.test(value.trim())) {
			placeholders.push(key);
		}
	}
	return placeholders;
}

/**
 * Computes a side-effect-free preview of installing a server across target clients.
 */
export function buildInstallPlan(
	serverName: string,
	entry: ServerEntry,
	targetClient?: ClientType,
): InstallPlan {
	const { clients, error } = resolveTargetClients(targetClient);
	if (error) {
		throw new Error(error);
	}

	const targetClients: InstallPreviewItem[] = clients.map((client) => {
		const detected = client.isInstalled();
		const existingMap = detected ? client.listServers() : {};
		const hasExisting = Object.prototype.hasOwnProperty.call(existingMap, serverName);
		return {
			clientType: client.type,
			displayName: client.displayName,
			detected,
			action: hasExisting ? "overwrite" : "create",
			...(hasExisting ? { existingEntry: existingMap[serverName] } : {}),
			proposedEntry: entry,
		};
	});

	return {
		serverName,
		targetClients,
		placeholderEnvVars: findPlaceholderEnvVars(entry),
	};
}

/**
 * Installs a server entry directly into one or more AI client config files.
 *
 * @param serverName  Key to use in the client's mcpServers map
 * @param entry       The ServerEntry config to write
 * @param targetClient  Optional: install only to this client type
 * @returns Array of per-client install results
 */
export function installDirect(
	serverName: string,
	entry: ServerEntry,
	targetClient?: ClientType,
): InstallResult[] {
	let clients: ClientHandler[];

	if (targetClient) {
		// Install to a specific client (whether detected or not)
		try {
			clients = [getClientByType(targetClient)];
		} catch (err) {
			return [
				{
					client: { type: targetClient, displayName: targetClient } as ClientHandler,
					success: false,
					error: String(err),
				},
			];
		}
	} else {
		// Auto-detect installed clients
		clients = detectInstalledClients();
		if (clients.length === 0) {
			logger.warn("No AI clients detected on this machine.");
			return [];
		}
	}

	const results: InstallResult[] = [];

	for (const client of clients) {
		try {
			client.addServer(serverName, entry);
			results.push({ client, success: true });
		} catch (err) {
			results.push({ client, success: false, error: String(err) });
		}
	}

	return results;
}
