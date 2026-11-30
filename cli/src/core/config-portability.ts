import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType, ServerEntry } from "../clients/types.js";

export interface ConfigSnapshot {
	schemaVersion: 1;
	exportedAt: string;
	clients: Partial<Record<ClientType, Record<string, ServerEntry>>>;
	serverCount: number;
}

export interface ImportClientResult {
	client: ClientType;
	displayName: string;
	imported: string[];
	skipped: string[];
}

export interface ImportReport {
	dryRun: boolean;
	overwrite: boolean;
	totalImported: number;
	totalSkipped: number;
	clients: ImportClientResult[];
}

export interface ImportOptions {
	client?: ClientType;
	overwrite?: boolean;
	dryRun?: boolean;
}

const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isValidServerEntry(value: unknown): value is ServerEntry {
	if (typeof value !== "object" || value === null || Array.isArray(value)) {
		return false;
	}
	const entry = value as Record<string, unknown>;
	const hasCommand = typeof entry.command === "string" && entry.command.trim().length > 0;
	const hasUrl = typeof entry.url === "string" && entry.url.trim().length > 0;
	return hasCommand || hasUrl;
}

export interface ExportOptions {
	servers?: string[];
	excludeServers?: string[];
}

export interface PortableMcpServersSnapshot {
	mcpServers: Record<string, ServerEntry>;
	serverCount: number;
	clients: ClientType[];
}

/**
 * Exports configured MCP server definitions across all detected AI clients
 * (or one explicitly requested client) into a portable versioned JSON snapshot.
 */
export function exportClientConfigs(
	clientFilter?: ClientType,
	options: ExportOptions = {},
): ConfigSnapshot {
	const validTypes = new Set(getValidClientTypes());
	if (clientFilter && !validTypes.has(clientFilter)) {
		throw new Error(`Unknown client type "${clientFilter}".`);
	}

	const serverAllow =
		options.servers && options.servers.length > 0
			? new Set(options.servers.map((s) => s.trim()).filter(Boolean))
			: null;
	const serverExclude =
		options.excludeServers && options.excludeServers.length > 0
			? new Set(options.excludeServers.map((s) => s.trim()).filter(Boolean))
			: null;

	const targetTypes = clientFilter
		? [clientFilter]
		: getValidClientTypes().filter((type) => getClientByType(type).isInstalled());

	const clients: Partial<Record<ClientType, Record<string, ServerEntry>>> = {};
	let serverCount = 0;

	for (const type of targetTypes) {
		const rawServers = getClientByType(type).listServers();
		const servers: Record<string, ServerEntry> = {};
		for (const [name, entry] of Object.entries(rawServers)) {
			if (serverAllow && !serverAllow.has(name)) continue;
			if (serverExclude?.has(name)) continue;
			servers[name] = entry;
		}
		const names = Object.keys(servers);
		if (names.length > 0 || (clientFilter && !serverAllow && !serverExclude)) {
			clients[type] = servers;
			serverCount += names.length;
		}
	}

	return {
		schemaVersion: 1,
		exportedAt: new Date().toISOString(),
		clients,
		serverCount,
	};
}

/**
 * Exports configured MCP servers flattened into standard `.mcp.json` `{ mcpServers }` format.
 */
export function exportPortableMcpServers(
	clientFilter?: ClientType,
	options: ExportOptions = {},
): PortableMcpServersSnapshot {
	const snapshot = exportClientConfigs(clientFilter, options);
	const mcpServers: Record<string, ServerEntry> = {};
	const clients: ClientType[] = [];

	for (const type of Object.keys(snapshot.clients) as ClientType[]) {
		const clientMap = snapshot.clients[type];
		if (!clientMap) continue;
		const names = Object.keys(clientMap);
		if (names.length > 0) {
			clients.push(type);
		}
		for (const [name, entry] of Object.entries(clientMap)) {
			if (!Object.hasOwn(mcpServers, name)) {
				mcpServers[name] = entry;
			}
		}
	}

	return {
		mcpServers,
		serverCount: Object.keys(mcpServers).length,
		clients,
	};
}

/**
 * Validates and imports MCP server entries from a previously exported JSON snapshot
 * into local AI client configuration files with optional dry-run and overwrite control.
 */
export function importClientConfigs(snapshot: unknown, options: ImportOptions = {}): ImportReport {
	if (typeof snapshot !== "object" || snapshot === null || Array.isArray(snapshot)) {
		throw new Error("Invalid snapshot: expected a JSON object.");
	}

	const doc = snapshot as Record<string, unknown>;
	if (doc.schemaVersion !== undefined && doc.schemaVersion !== 1) {
		throw new Error(`Unsupported snapshot schemaVersion: ${String(doc.schemaVersion)}`);
	}

	const validTypes = new Set(getValidClientTypes());
	if (options.client && !validTypes.has(options.client)) {
		throw new Error(`Unknown client type "${options.client}".`);
	}

	let clientEntries: [string, unknown][];
	if (typeof doc.clients === "object" && doc.clients !== null && !Array.isArray(doc.clients)) {
		clientEntries = Object.entries(doc.clients as Record<string, unknown>);
	} else if (
		doc.clients === undefined &&
		typeof doc.mcpServers === "object" &&
		doc.mcpServers !== null &&
		!Array.isArray(doc.mcpServers)
	) {
		const targetTypes = options.client
			? [options.client]
			: getValidClientTypes().filter((type) => getClientByType(type).isInstalled());
		clientEntries = targetTypes.map((type) => [type, doc.mcpServers]);
	} else {
		throw new Error('Invalid snapshot: expected a "clients" map or "mcpServers" object.');
	}

	const dryRun = options.dryRun ?? false;
	const overwrite = options.overwrite ?? false;
	const results: ImportClientResult[] = [];
	let totalImported = 0;
	let totalSkipped = 0;

	for (const [rawClient, rawServers] of clientEntries) {
		if (!validTypes.has(rawClient as ClientType)) {
			throw new Error(`Snapshot contains unknown client "${rawClient}".`);
		}
		const clientType = rawClient as ClientType;
		if (options.client && options.client !== clientType) {
			continue;
		}
		if (typeof rawServers !== "object" || rawServers === null || Array.isArray(rawServers)) {
			throw new Error(`Invalid server map for client "${clientType}".`);
		}

		const handler = getClientByType(clientType);
		const existing = handler.listServers();
		const imported: string[] = [];
		const skipped: string[] = [];

		for (const [serverName, rawEntry] of Object.entries(rawServers as Record<string, unknown>)) {
			if (RESERVED_KEYS.has(serverName) || !serverName.trim()) {
				throw new Error(`Snapshot contains invalid server name "${serverName}".`);
			}
			if (!isValidServerEntry(rawEntry)) {
				throw new Error(
					`Invalid server entry "${serverName}" for client "${clientType}": expected command or url.`,
				);
			}
			if (Object.hasOwn(existing, serverName) && !overwrite) {
				skipped.push(serverName);
				continue;
			}
			if (!dryRun) {
				handler.addServer(serverName, rawEntry);
			}
			imported.push(serverName);
		}

		totalImported += imported.length;
		totalSkipped += skipped.length;
		results.push({
			client: clientType,
			displayName: handler.displayName,
			imported,
			skipped,
		});
	}

	return {
		dryRun,
		overwrite,
		totalImported,
		totalSkipped,
		clients: results,
	};
}
