import { getClientByType, getValidClientTypes } from "../clients/client-detector.js";
import type { ClientType, ServerEntry } from "../clients/types.js";

export interface ClientDiffChangedEntry {
	name: string;
	fields: string[];
}

export interface ClientDiffReport {
	left: ClientType;
	leftDisplayName: string;
	right: ClientType;
	rightDisplayName: string;
	onlyLeft: string[];
	onlyRight: string[];
	changed: ClientDiffChangedEntry[];
	identical: string[];
}

function stableRecordEntries(rec?: Record<string, string>): Array<[string, string]> {
	if (!rec) return [];
	return Object.keys(rec)
		.sort()
		.map((k) => [k, rec[k] ?? ""]);
}

function diffServerEntries(a: ServerEntry, b: ServerEntry): string[] {
	const fields: string[] = [];
	if ((a.command ?? "") !== (b.command ?? "")) {
		fields.push("command");
	}
	if (JSON.stringify(a.args ?? []) !== JSON.stringify(b.args ?? [])) {
		fields.push("args");
	}
	if ((a.url ?? "") !== (b.url ?? "")) {
		fields.push("url");
	}
	if ((a.type ?? "") !== (b.type ?? "")) {
		fields.push("type");
	}
	if (JSON.stringify(stableRecordEntries(a.env)) !== JSON.stringify(stableRecordEntries(b.env))) {
		fields.push("env");
	}
	return fields;
}

/**
 * Parses a comma-separated `--server` filter list into unique server names.
 */
export function parseServerFilter(raw: string | undefined): string[] | undefined {
	if (!raw) return undefined;
	const items = raw
		.split(",")
		.map((s) => s.trim())
		.filter(Boolean);
	return items.length > 0 ? items : undefined;
}

/**
 * Returns a diff report with `identical` cleared when `onlyChanged` is enabled.
 */
export function applyOnlyChanged(report: ClientDiffReport, onlyChanged: boolean): ClientDiffReport {
	return onlyChanged ? { ...report, identical: [] } : report;
}

/**
 * Compares configured MCP servers between two AI clients without leaking raw env secret values.
 */
export function diffClientConfigs(
	left: ClientType,
	right: ClientType,
	serverFilter?: string[],
	excludeServers?: string[],
): ClientDiffReport {
	const valid = new Set(getValidClientTypes());
	if (!valid.has(left)) {
		throw new Error(`Unknown left client "${left}".`);
	}
	if (!valid.has(right)) {
		throw new Error(`Unknown right client "${right}".`);
	}

	const leftHandler = getClientByType(left);
	const rightHandler = getClientByType(right);
	const leftServers = leftHandler.listServers();
	const rightServers = rightHandler.listServers();
	const filterSet = serverFilter && serverFilter.length > 0 ? new Set(serverFilter) : undefined;
	const excludeSet =
		excludeServers && excludeServers.length > 0 ? new Set(excludeServers) : undefined;

	const names = new Set(
		[...Object.keys(leftServers), ...Object.keys(rightServers)].filter(
			(n) => (!filterSet || filterSet.has(n)) && (!excludeSet || !excludeSet.has(n)),
		),
	);
	const onlyLeft: string[] = [];
	const onlyRight: string[] = [];
	const changed: ClientDiffChangedEntry[] = [];
	const identical: string[] = [];

	for (const name of [...names].sort()) {
		const leftEntry = leftServers[name];
		const rightEntry = rightServers[name];
		if (leftEntry && !rightEntry) {
			onlyLeft.push(name);
		} else if (!leftEntry && rightEntry) {
			onlyRight.push(name);
		} else if (leftEntry && rightEntry) {
			const fields = diffServerEntries(leftEntry, rightEntry);
			if (fields.length > 0) {
				changed.push({ name, fields });
			} else {
				identical.push(name);
			}
		}
	}

	return {
		left: leftHandler.type,
		leftDisplayName: leftHandler.displayName,
		right: rightHandler.type,
		rightDisplayName: rightHandler.displayName,
		onlyLeft,
		onlyRight,
		changed,
		identical,
	};
}

/**
 * Returns true when two clients differ in server set or server configuration.
 */
export function hasClientDiff(report: ClientDiffReport): boolean {
	return report.onlyLeft.length > 0 || report.onlyRight.length > 0 || report.changed.length > 0;
}

/**
 * Summarizes comparison counts across a client diff report.
 */
export function summarizeClientDiff(report: ClientDiffReport): {
	totalCompared: number;
	onlyLeftCount: number;
	onlyRightCount: number;
	changedCount: number;
	identicalCount: number;
	hasDiff: boolean;
} {
	const onlyLeftCount = report.onlyLeft.length;
	const onlyRightCount = report.onlyRight.length;
	const changedCount = report.changed.length;
	const identicalCount = report.identical.length;
	return {
		totalCompared: onlyLeftCount + onlyRightCount + changedCount + identicalCount,
		onlyLeftCount,
		onlyRightCount,
		changedCount,
		identicalCount,
		hasDiff: hasClientDiff(report),
	};
}
