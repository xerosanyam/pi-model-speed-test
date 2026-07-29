import { completeSimple, type Message, type Model } from "@earendil-works/pi-ai/compat";
import { CONFIG_DIR_NAME, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { readFile, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";

const STATUS_ID = "model-speed-test";
const CACHE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 45_000;
const MAX_MODELS = 10;
const THINKING_LEVELS = new Set(["off", "minimal", "low", "medium", "high", "xhigh", "max"]);

const agentDir = process.env.PI_CODING_AGENT_DIR ?? join(homedir(), ".pi", "agent");
const globalSettingsPath = join(agentDir, "settings.json");
const cachePath = join(agentDir, "model-speed-test.json");

type SpeedResult = {
	provider: string;
	model: string;
	milliseconds?: number;
	error?: string;
};

type SpeedCache = {
	testedAt: number;
	results: SpeedResult[];
};

let running: Promise<SpeedCache | undefined> | undefined;
let sessionController: AbortController | undefined;

function shortError(error: unknown): string {
	const text = error instanceof Error ? error.message : String(error);
	return text.replace(/\s+/g, " ").slice(0, 140);
}

function formatDuration(milliseconds: number): string {
	return milliseconds < 1000 ? `${Math.round(milliseconds)}ms` : `${(milliseconds / 1000).toFixed(1)}s`;
}

function modelKey(result: Pick<SpeedResult, "provider" | "model">): string {
	return `${result.provider}/${result.model}`;
}

function winner(cache: SpeedCache): SpeedResult | undefined {
	return cache.results
		.filter((result): result is SpeedResult & { milliseconds: number } => result.milliseconds !== undefined)
		.sort((a, b) => a.milliseconds - b.milliseconds)[0];
}

function statusText(cache: SpeedCache): string | undefined {
	const fastest = winner(cache);
	return fastest ? `⚡ ${fastest.model}: ${formatDuration(fastest.milliseconds!)}` : undefined;
}

async function readJson(path: string): Promise<unknown> {
	try {
		return JSON.parse(await readFile(path, "utf8"));
	} catch {
		return undefined;
	}
}

async function readCache(): Promise<SpeedCache | undefined> {
	const value = await readJson(cachePath);
	if (!value || typeof value !== "object") return undefined;
	const cache = value as Partial<SpeedCache>;
	return typeof cache.testedAt === "number" && Array.isArray(cache.results) ? (cache as SpeedCache) : undefined;
}

async function writeCache(cache: SpeedCache): Promise<void> {
	const temporaryPath = `${cachePath}.${process.pid}.tmp`;
	await writeFile(temporaryPath, `${JSON.stringify(cache, null, 2)}\n`, "utf8");
	await rename(temporaryPath, cachePath);
}

function stripThinkingSuffix(pattern: string): string {
	const colon = pattern.lastIndexOf(":");
	if (colon < 0 || !THINKING_LEVELS.has(pattern.slice(colon + 1))) return pattern;
	return pattern.slice(0, colon);
}

function globRegex(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
	return new RegExp(`^${escaped}$`, "i");
}

async function scopedPatterns(ctx: ExtensionContext): Promise<string[]> {
	const globalSettings = (await readJson(globalSettingsPath)) as { enabledModels?: unknown } | undefined;
	let enabledModels = globalSettings?.enabledModels;

	if (ctx.isProjectTrusted()) {
		const projectSettings = (await readJson(join(ctx.cwd, CONFIG_DIR_NAME, "settings.json"))) as
			| { enabledModels?: unknown }
			| undefined;
		if (projectSettings?.enabledModels !== undefined) enabledModels = projectSettings.enabledModels;
	}

	return Array.isArray(enabledModels)
		? enabledModels.filter((value): value is string => typeof value === "string").map(stripThinkingSuffix)
		: [];
}

async function scopedModels(ctx: ExtensionContext): Promise<Model<any>[]> {
	const patterns = await scopedPatterns(ctx);
	if (patterns.length === 0) return [];

	const available = ctx.modelRegistry.getAvailable();
	const selected = new Map<string, Model<any>>();
	for (const pattern of patterns) {
		const slash = pattern.indexOf("/");
		if (slash > 0 && !pattern.includes("*") && !pattern.includes("?")) {
			const model = ctx.modelRegistry.find(pattern.slice(0, slash), pattern.slice(slash + 1));
			if (model) selected.set(`${model.provider}/${model.id}`, model);
			continue;
		}

		const regex = globRegex(pattern);
		for (const model of available) {
			const key = `${model.provider}/${model.id}`;
			if (regex.test(key) || regex.test(model.id)) selected.set(key, model);
		}
	}
	return [...selected.values()].slice(0, MAX_MODELS);
}

async function benchmarkModel(model: Model<any>, ctx: ExtensionContext, parentSignal: AbortSignal): Promise<SpeedResult> {
	const identity = { provider: model.provider, model: model.id };
	try {
		const auth = await ctx.modelRegistry.getApiKeyAndHeaders(model);
		if (!auth.ok) return { ...identity, error: auth.error };
		if (!auth.apiKey) return { ...identity, error: "No API key" };

		const controller = new AbortController();
		const abort = () => controller.abort(parentSignal.reason);
		parentSignal.addEventListener("abort", abort, { once: true });
		const timeout = setTimeout(() => controller.abort(new Error("Timed out")), REQUEST_TIMEOUT_MS);
		const prompt: Message = {
			role: "user",
			content: [{ type: "text", text: "Reply with exactly: OK" }],
			timestamp: Date.now(),
		};
		const started = performance.now();
		try {
			const response = await completeSimple(
				model,
				{ messages: [prompt] },
				{
					apiKey: auth.apiKey,
					headers: auth.headers,
					env: auth.env,
					signal: controller.signal,
					reasoning: "minimal",
					maxTokens: 128,
					maxRetries: 0,
					timeoutMs: REQUEST_TIMEOUT_MS,
				},
			);
			if (response.stopReason === "error" || response.stopReason === "aborted") {
				return { ...identity, error: response.errorMessage ?? response.stopReason };
			}
			return { ...identity, milliseconds: performance.now() - started };
		} finally {
			clearTimeout(timeout);
			parentSignal.removeEventListener("abort", abort);
		}
	} catch (error) {
		return { ...identity, error: shortError(error) };
	}
}

async function runBenchmark(ctx: ExtensionContext, announce: boolean): Promise<SpeedCache | undefined> {
	if (running) return running;

	running = (async () => {
		const models = await scopedModels(ctx);
		if (models.length === 0) {
			if (announce) ctx.ui.notify("Speed test: no explicit scoped models found", "warning");
			return undefined;
		}

		sessionController = new AbortController();
		ctx.ui.setStatus(STATUS_ID, `⚡ testing ${models.length} models…`);
		const results = await Promise.all(models.map((model) => benchmarkModel(model, ctx, sessionController!.signal)));
		if (sessionController.signal.aborted) return undefined;

		const cache = { testedAt: Date.now(), results } satisfies SpeedCache;
		await writeCache(cache);
		ctx.ui.setStatus(STATUS_ID, statusText(cache));

		if (announce) {
			const lines = [...results]
				.sort((a, b) => (a.milliseconds ?? Infinity) - (b.milliseconds ?? Infinity))
				.map((result) =>
					result.milliseconds !== undefined
						? `${modelKey(result)} ${formatDuration(result.milliseconds)}`
						: `${modelKey(result)} failed: ${result.error}`,
				);
			ctx.ui.notify(`Model speed test\n${lines.join("\n")}`, winner(cache) ? "info" : "warning");
		}
		return cache;
	})()
		.catch((error) => {
			ctx.ui.setStatus(STATUS_ID, undefined);
			if (announce) ctx.ui.notify(`Speed test failed: ${shortError(error)}`, "error");
			return undefined;
		})
		.finally(() => {
			running = undefined;
			sessionController = undefined;
		});

	return running;
}

export default function (pi: ExtensionAPI) {
	pi.on("session_start", async (event, ctx) => {
		if (ctx.mode !== "tui") return;
		const cache = await readCache();
		if (cache) ctx.ui.setStatus(STATUS_ID, statusText(cache));
		if (event.reason === "reload") return;
		if (!cache || Date.now() - cache.testedAt >= CACHE_MAX_AGE_MS) void runBenchmark(ctx, false);
	});

	pi.on("session_shutdown", () => {
		sessionController?.abort(new Error("Pi session closed"));
	});

	pi.registerCommand("speed-test", {
		description: "Benchmark scoped models, or show cached results with /speed-test cached",
		handler: async (args, ctx) => {
			if (args.trim() === "cached") {
				const cache = await readCache();
				if (!cache) {
					ctx.ui.notify("No cached model speed test", "warning");
					return;
				}
				const age = formatDuration(Date.now() - cache.testedAt);
				const lines = [...cache.results]
					.sort((a, b) => (a.milliseconds ?? Infinity) - (b.milliseconds ?? Infinity))
					.map((result) =>
						result.milliseconds !== undefined
							? `${modelKey(result)} ${formatDuration(result.milliseconds)}`
							: `${modelKey(result)} failed: ${result.error}`,
					);
				ctx.ui.notify(`Cached ${age} ago\n${lines.join("\n")}`, "info");
				return;
			}
			await runBenchmark(ctx, true);
		},
	});
}
