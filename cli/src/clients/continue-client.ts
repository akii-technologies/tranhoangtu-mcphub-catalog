import path from "node:path";
import { BaseClientHandler } from "./base-client-handler.js";
import type { ClientType } from "./types.js";

/**
 * Continue client handler.
 * Config: ~/.continue/config.json
 * Root key: mcpServers
 */
export class ContinueClient extends BaseClientHandler {
	readonly type: ClientType = "continue";
	readonly displayName = "Continue";

	protected getConfigPath(): string {
		const home = process.env.HOME || process.env.USERPROFILE || "~";
		return path.join(home, ".continue", "config.json");
	}

	protected getRootKey(): string {
		return "mcpServers";
	}
}
