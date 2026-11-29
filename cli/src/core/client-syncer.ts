import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType } from "../clients/types.js";

export interface SyncClientTargetResult {
	client: ClientType;
	displayName: string;
	synced: string[];
	skipped: string[];
}

export interface SyncReport {
	from: ClientType;
	sourceServerCount: number;
	dryRun: boolean;
	overwrite: boolean;
	targets: SyncClientTargetResult[];
}

export interface SyncOptions {
	from: ClientType;
	to?: ClientType;
	dryRun?: boolean;
	overwrite?: boolean;
}

/**
 * Copies MCP server entries from one AI client config to one explicit target
 * client or to all other detected AI clients, preserving existing entries unless
 * `overwrite` is enabled.
 */
export function syncClientServers(options: SyncOptions): SyncReport {
	const dryRun = options.dryRun ?? false;
	const overwrite = options.overwrite ?? false;

	if (options.to && options.to === options.from) {
		throw new Error(`Source and target client cannot be the same ("${options.from}").`);
	}

	const fromHandler = getClientByType(options.from);
	const sourceServers = fromHandler.listServers();
	const sourceNames = Object.keys(sourceServers);

	const targetTypes: ClientType[] = options.to
		? [options.to]
		: getValidClientTypes().filter(
				(clientType) => clientType !== options.from && getClientByType(clientType).isInstalled(),
			);

	const targets: SyncClientTargetResult[] = [];
	for (const clientType of targetTypes) {
		const targetHandler = getClientByType(clientType);
		const existing = targetHandler.listServers();
		const synced: string[] = [];
		const skipped: string[] = [];

		for (const name of sourceNames) {
			const entry = sourceServers[name];
			if (!entry) continue;
			if (Object.hasOwn(existing, name) && !overwrite) {
				skipped.push(name);
				continue;
			}
			if (!dryRun) {
				targetHandler.addServer(name, entry);
			}
			synced.push(name);
		}

		targets.push({
			client: clientType,
			displayName: targetHandler.displayName,
			synced,
			skipped,
		});
	}

	return {
		from: options.from,
		sourceServerCount: sourceNames.length,
		dryRun,
		overwrite,
		targets,
	};
}
