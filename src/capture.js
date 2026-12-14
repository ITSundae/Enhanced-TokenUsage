/**
 * Non-invasive fetch tap for SillyTavern generation requests/responses.
 * Extracts cached/uncached tokens, API-reported cost, upstream sub-provider,
 * and applies opt-in OpenRouter Flex (:floor / service_tier) routing.
 */

import { normalizeSource, stripRoutingVariant } from './constants.js';

const GENERATION_URLS = [
    '/api/backends/chat-completions/generate',
    '/api/backends/text-completions/generate',
];

function toFiniteNumber(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? val : null;
    if (typeof val === 'string' && val.trim() !== '') {
        const n = Number(val);
        return Number.isFinite(n) ? n : null;
    }
    return null;
}

export function isGenerationUrl(url) {
    const normalized = String(url || '').toLowerCase();
    return GENERATION_URLS.some(pattern => normalized.includes(pattern));
}

function toOpenRouterProviderSlug(name) {
    return String(name || '')
        .trim()
        .toLowerCase()
        .replace(/\s+/g, '-');
}

function expandProviderListWithFlex(list) {
    if (!Array.isArray(list) || list.length === 0) {
        return { list, modified: false };
    }

    const next = [];
    const seen = new Set();
    let modified = false;

    for (const rawEntry of list) {
        const entry = typeof rawEntry === 'string' ? rawEntry.trim() : '';
        if (!entry) continue;
        const lower = entry.toLowerCase();

        if (!entry.includes('/')) {
            const flexSlug = `${toOpenRouterProviderSlug(entry)}/flex`;
            if (flexSlug !== '/flex' && !seen.has(flexSlug)) {
                next.push(flexSlug);
                seen.add(flexSlug);
                modified = true;
            }
        }

        if (!seen.has(lower)) {
            next.push(entry);
            seen.add(lower);
        }
    }

    return { list: next, modified };
}

/**
 * Apply opt-in OpenRouter routing to an outbound SillyTavern generation body.
 * `:floor` is controlled by `openRouterFlex`, and `<slug>/flex` provider array
 * expansion is controlled by `openRouterFlex && forceProviderOrder`.
 * Returns { body, flexRequested, modified }.
 * @param {object} parsedBody
 * @param {boolean} openRouterFlex
 * @param {boolean} [forceProviderOrder=true]
 * @returns {{ body: object, flexRequested: boolean, modified: boolean }}
 */
export function applyOpenRouterFlexToPayload(parsedBody, openRouterFlex, forceProviderOrder = true) {
    if (!parsedBody || typeof parsedBody !== 'object' || !openRouterFlex) {
        return { body: parsedBody, flexRequested: false, modified: false };
    }

    const source = normalizeSource(parsedBody.chat_completion_source);
    const rawModel = typeof parsedBody.model === 'string' ? parsedBody.model.trim() : '';

    if (source === 'openrouter' && rawModel) {
        if (/:(?:nitro|free|online|thinking|extended)$/i.test(rawModel)) {
            return { body: parsedBody, flexRequested: false, modified: false };
        }

        let modified = false;
        const nextBody = { ...parsedBody };

        if (!/:floor$/i.test(rawModel)) {
            nextBody.model = `${rawModel}:floor`;
            modified = true;
        }

        // OpenRouter's explicit provider.order overrides :floor sorting, and base
        // provider slugs (e.g. "DeepInfra") do not match tier-suffixed Flex endpoints.
        // Prepending "<slug>/flex" before each base provider lets OpenRouter try that
        // provider's Flex tier first while falling back to the same provider's standard
        // endpoint if Flex is unsupported or at capacity (preserving allow_fallbacks: false).
        // Note: SillyTavern's frontend sends `provider` as an Array (e.g. ['DeepInfra']),
        // which the ST backend wraps into `{ order: [...], allow_fallbacks }`.
        if (forceProviderOrder) {
            if (Array.isArray(parsedBody.provider) && parsedBody.provider.length > 0) {
                const expanded = expandProviderListWithFlex(parsedBody.provider);
                if (expanded.modified) {
                    nextBody.provider = expanded.list;
                    modified = true;
                }
            } else if (parsedBody.provider && typeof parsedBody.provider === 'object') {
                let providerModified = false;
                const nextProvider = { ...parsedBody.provider };

                if (Array.isArray(parsedBody.provider.order) && parsedBody.provider.order.length > 0) {
                    const expanded = expandProviderListWithFlex(parsedBody.provider.order);
                    if (expanded.modified) {
                        nextProvider.order = expanded.list;
                        providerModified = true;
                    }
                }
                if (Array.isArray(parsedBody.provider.only) && parsedBody.provider.only.length > 0) {
                    const expanded = expandProviderListWithFlex(parsedBody.provider.only);
                    if (expanded.modified) {
                        nextProvider.only = expanded.list;
                        providerModified = true;
                    }
                }

                if (providerModified) {
                    nextBody.provider = nextProvider;
                    modified = true;
                }
            }

            if (Array.isArray(parsedBody.providers) && parsedBody.providers.length > 0) {
                const expanded = expandProviderListWithFlex(parsedBody.providers);
                if (expanded.modified) {
                    nextBody.providers = expanded.list;
                    modified = true;
                }
            }

            if (Array.isArray(parsedBody.openrouter_providers) && parsedBody.openrouter_providers.length > 0) {
                const expanded = expandProviderListWithFlex(parsedBody.openrouter_providers);
                if (expanded.modified) {
                    nextBody.openrouter_providers = expanded.list;
                    modified = true;
                }
            }
        }

        return {
            body: modified ? nextBody : parsedBody,
            flexRequested: true,
            modified,
        };
    }

    if (source === 'custom' && String(parsedBody.custom_url || '').toLowerCase().includes('openrouter.ai')) {
        const existingInclude = typeof parsedBody.custom_include_body === 'string'
            ? parsedBody.custom_include_body
            : '';
        if (/^\s*service_tier\s*:/m.test(existingInclude)) {
            return {
                body: parsedBody,
                flexRequested: /service_tier\s*:\s*["']?flex["']?/i.test(existingInclude),
                modified: false,
            };
        }
        const nextInclude = existingInclude.trim()
            ? `${existingInclude.replace(/\s+$/, '')}\nservice_tier: flex`
            : 'service_tier: flex';
        return {
            body: { ...parsedBody, custom_include_body: nextInclude },
            flexRequested: true,
            modified: true,
        };
    }

    return { body: parsedBody, flexRequested: false, modified: false };
}

/**
 * Determine whether a completed response was served on the Flex tier.
 * - If the API explicitly reports `service_tier` (e.g. "flex" or "default"), trust it.
 * - If `service_tier` is omitted (common in streaming SSE responses), fall back to
 *   whether Flex was requested on the outbound payload.
 * @param {{ serviceTier?: string|null }|null} extracted
 * @param {{ flexRequested?: boolean }|null} [requestMeta]
 * @returns {boolean}
 */
export function resolveFlexFlag(extracted, requestMeta = null) {
    if (extracted && typeof extracted.serviceTier === 'string' && extracted.serviceTier.trim()) {
        return extracted.serviceTier.trim().toLowerCase() === 'flex';
    }
    return Boolean(requestMeta?.flexRequested);
}

/**
 * Extract normalized token usage, cache breakdown, cost, and upstream provider
 * from an API JSON payload (OpenAI, OpenRouter, DeepSeek, Anthropic, llama.cpp).
 * @param {any} json
 * @returns {{
 *   input: number|null,
 *   cachedInput: number,
 *   cacheWriteInput: number,
 *   output: number|null,
 *   total: number|null,
 *   reasoningTokens: number|null,
 *   cost: number|null,
 *   upstreamProvider: string|null,
 *   serviceTier: string|null,
 *   model: string|null,
 * }|null}
 */
export function extractUsageFromPayload(json) {
    if (!json || typeof json !== 'object') return null;

    const usage = (json.usage && typeof json.usage === 'object')
        ? json.usage
        : (json.message?.usage && typeof json.message.usage === 'object' ? json.message.usage : null);
    const timings = json.timings && typeof json.timings === 'object' ? json.timings : null;

    const upstreamProvider = typeof json.provider === 'string' && json.provider.trim()
        ? json.provider.trim()
        : null;
    const rawServiceTier = (typeof json.service_tier === 'string' && json.service_tier.trim())
        ? json.service_tier
        : (typeof json.routed_service_tier === 'string' && json.routed_service_tier.trim()
            ? json.routed_service_tier
            : (typeof usage?.service_tier === 'string' && usage.service_tier.trim() ? usage.service_tier : null));
    const serviceTier = rawServiceTier ? rawServiceTier.trim().toLowerCase() : null;
    const model = typeof json.model === 'string' && json.model.trim()
        ? stripRoutingVariant(json.model)
        : null;

    if (!usage && !timings && json.prompt_eval_count === undefined && json.eval_count === undefined) {
        if (!upstreamProvider && !serviceTier) return null;
        return {
            input: null,
            cachedInput: 0,
            cacheWriteInput: 0,
            output: null,
            total: null,
            reasoningTokens: null,
            cost: null,
            upstreamProvider,
            serviceTier,
            model,
        };
    }

    const cacheReadRaw =
        toFiniteNumber(usage?.prompt_tokens_details?.cached_tokens) ??
        toFiniteNumber(usage?.prompt_cache_hit_tokens) ??
        toFiniteNumber(usage?.cache_read_input_tokens) ??
        toFiniteNumber(timings?.cache_n) ??
        0;

    const cacheWriteRaw =
        toFiniteNumber(usage?.prompt_tokens_details?.cache_write_tokens) ??
        toFiniteNumber(usage?.cache_creation_input_tokens) ??
        0;

    const openaiPrompt = toFiniteNumber(usage?.prompt_tokens);
    const anthropicInput = toFiniteNumber(usage?.input_tokens);

    let input = null;
    if (openaiPrompt !== null) {
        input = openaiPrompt;
    } else if (anthropicInput !== null) {
        // Anthropic's input_tokens excludes cache_read_input_tokens and cache_creation_input_tokens
        input = anthropicInput + Math.max(0, cacheReadRaw) + Math.max(0, cacheWriteRaw);
    } else {
        input = toFiniteNumber(timings?.prompt_n) ?? toFiniteNumber(json.prompt_eval_count);
    }

    const output =
        toFiniteNumber(usage?.completion_tokens) ??
        toFiniteNumber(usage?.output_tokens) ??
        toFiniteNumber(timings?.predicted_n) ??
        toFiniteNumber(json.eval_count);

    const total =
        toFiniteNumber(usage?.total_tokens) ??
        (input !== null && output !== null ? input + output : null);

    const reasoningTokens =
        toFiniteNumber(usage?.completion_tokens_details?.reasoning_tokens) ??
        toFiniteNumber(usage?.reasoning_tokens);

    const rawCost =
        toFiniteNumber(usage?.cost) ??
        toFiniteNumber(usage?.cost_details?.upstream_inference_cost);
    const cost = rawCost !== null && rawCost >= 0 ? rawCost : null;

    const cachedInput = input !== null
        ? Math.min(input, Math.max(0, cacheReadRaw))
        : Math.max(0, cacheReadRaw);
    const cacheWriteInput = input !== null
        ? Math.min(Math.max(0, input - cachedInput), Math.max(0, cacheWriteRaw))
        : Math.max(0, cacheWriteRaw);

    return {
        input,
        cachedInput,
        cacheWriteInput,
        output,
        total,
        reasoningTokens,
        cost,
        upstreamProvider,
        serviceTier,
        model,
    };
}

function mergeUsageChunk(merged, chunk) {
    if (!chunk) return merged;
    if (!merged) return { ...chunk };

    if (chunk.input !== null) merged.input = chunk.input;
    if (chunk.cachedInput > 0 || chunk.input !== null) merged.cachedInput = chunk.cachedInput;
    if (chunk.cacheWriteInput > 0) merged.cacheWriteInput = chunk.cacheWriteInput;
    if (chunk.output !== null) merged.output = chunk.output;
    if (chunk.total !== null) merged.total = chunk.total;
    if (chunk.reasoningTokens !== null) merged.reasoningTokens = chunk.reasoningTokens;
    if (chunk.cost !== null) merged.cost = chunk.cost;
    if (chunk.upstreamProvider) merged.upstreamProvider = chunk.upstreamProvider;
    if (chunk.serviceTier) merged.serviceTier = chunk.serviceTier;
    if (chunk.model) merged.model = chunk.model;
    return merged;
}

function processSseLine(rawLine, state) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) return;
    state.sawAnyDataLine = true;
    const payload = line.slice(5).trim();
    if (!payload) return;
    if (payload === '[DONE]') {
        state.sawDone = true;
        return;
    }

    let parsed;
    try {
        parsed = JSON.parse(payload);
    } catch {
        return;
    }

    const chunk = extractUsageFromPayload(parsed);
    if (chunk) {
        state.merged = mergeUsageChunk(state.merged, chunk);
    }
}

/**
 * Parse raw SSE response text into merged usage & provider metadata.
 * @param {string} rawSseText
 */
export function parseSSEUsage(rawSseText) {
    if (typeof rawSseText !== 'string' || !rawSseText.trim()) return null;

    const state = { merged: null, sawDone: false, sawAnyDataLine: false };
    const lines = rawSseText.split(/\r?\n/);

    for (const rawLine of lines) {
        processSseLine(rawLine, state);
        if (state.sawDone) break;
    }

    return state.merged;
}

/**
 * Incrementally read a streaming SSE ReadableStream chunk-by-chunk, resolving
 * immediately upon `data: [DONE]` without waiting for keep-alive HTTP EOF,
 * and preserving any parsed usage/provider metadata if the stream aborts.
 * @param {ReadableStream} readableStream
 * @param {(partial: object|null) => void} [onProgress]
 */
export async function consumeSseStream(readableStream, onProgress = null) {
    const state = { merged: null, sawDone: false, sawAnyDataLine: false };
    let aborted = false;

    if (!readableStream || typeof readableStream.getReader !== 'function') {
        return { extracted: null, sawDone: false, sawAnyDataLine: false, aborted: false };
    }

    const reader = readableStream.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            if (value) {
                buffer += typeof value === 'string'
                    ? value
                    : decoder.decode(value, { stream: true });
                const lines = buffer.split(/\r?\n/);
                buffer = lines.pop() || '';
                for (const rawLine of lines) {
                    processSseLine(rawLine, state);
                    if (state.sawDone) break;
                }
                if (typeof onProgress === 'function' && state.merged) {
                    onProgress(state.merged);
                }
                if (state.sawDone) break;
            }
        }
        buffer += decoder.decode();
        if (!state.sawDone && buffer.trim()) {
            for (const rawLine of buffer.split(/\r?\n/)) {
                processSseLine(rawLine, state);
                if (state.sawDone) break;
            }
        }
    } catch {
        aborted = true;
    } finally {
        try {
            await reader.cancel();
        } catch {
            // Ignore cancel errors on already-closed or aborted streams
        }
    }

    return {
        extracted: state.merged,
        sawDone: state.sawDone,
        sawAnyDataLine: state.sawAnyDataLine,
        aborted,
    };
}

function inferCustomHostname(customUrl) {
    if (!customUrl || typeof customUrl !== 'string') return null;
    try {
        return new URL(customUrl).hostname || null;
    } catch {
        return null;
    }
}

let fetchTapInstalled = false;
let latestPendingCapturePromise = null;
let latestCapturedBatch = null;
let latestInFlightBatch = null;

function buildCaptureBatch(extracted, requestMeta, captureMode = 'json', sawDone = false) {
    const isFlex = resolveFlexFlag(extracted, requestMeta);
    const upstreamProvider =
        extracted?.upstreamProvider ||
        (requestMeta?.source === 'custom' ? inferCustomHostname(requestMeta.customUrl) : null);

    return {
        source: requestMeta?.source || 'unknown',
        model: stripRoutingVariant(requestMeta?.model || extracted?.model || 'unknown'),
        input: extracted?.input ?? null,
        cachedInput: extracted?.cachedInput ?? 0,
        cacheWriteInput: extracted?.cacheWriteInput ?? 0,
        output: extracted?.output ?? null,
        total: extracted?.total ?? null,
        reasoningTokens: extracted?.reasoningTokens ?? null,
        cost: extracted?.cost ?? null,
        upstreamProvider,
        serviceTier: extracted?.serviceTier || null,
        flexRequested: Boolean(requestMeta?.flexRequested),
        isFlex,
        hasTokenCounts: Boolean(
            extracted &&
            extracted.input !== null &&
            extracted.output !== null,
        ),
        captureMode,
        sawDone,
        capturedAt: new Date().toISOString(),
    };
}

export async function consumeClonedResponse(clonedResponse, requestMeta) {
    try {
        if (!clonedResponse || !clonedResponse.ok) return null;

        const contentType = String(clonedResponse.headers?.get('content-type') || '').toLowerCase();
        const isSseHeader = contentType.includes('text/event-stream');

        let extracted = null;
        let captureMode = 'json';
        let sawDone = false;

        if (isSseHeader && clonedResponse.body && typeof clonedResponse.body.getReader === 'function') {
            const sseRes = await consumeSseStream(clonedResponse.body, (partial) => {
                latestInFlightBatch = buildCaptureBatch(partial, requestMeta, 'sse-partial', false);
            });
            extracted = sseRes.extracted;
            sawDone = sseRes.sawDone;
            captureMode = sseRes.aborted ? 'sse-aborted' : 'sse-stream';
        } else {
            const rawText = await clonedResponse.text();
            if (!rawText) {
                return requestMeta ? buildCaptureBatch(null, requestMeta, 'empty', false) : null;
            }
            if (isSseHeader || rawText.trimStart().startsWith('data:')) {
                extracted = parseSSEUsage(rawText);
                captureMode = 'sse-text';
                sawDone = rawText.includes('[DONE]');
            } else {
                const json = JSON.parse(rawText);
                extracted = extractUsageFromPayload(json);
                captureMode = 'json';
            }
        }

        const batch = buildCaptureBatch(extracted, requestMeta, captureMode, sawDone);
        latestCapturedBatch = batch;
        latestInFlightBatch = null;

        if (typeof console !== 'undefined' && typeof console.debug === 'function') {
            console.debug('[Token Usage Tracker] Captured generation:', {
                source: batch.source,
                model: batch.model,
                upstreamProvider: batch.upstreamProvider,
                serviceTier: batch.serviceTier,
                flexRequested: batch.flexRequested,
                isFlex: batch.isFlex,
                cost: batch.cost,
                input: batch.input,
                cachedInput: batch.cachedInput,
                output: batch.output,
                reasoningTokens: batch.reasoningTokens,
                captureMode: batch.captureMode,
                sawDone: batch.sawDone,
            });
        }
        return batch;
    } catch {
        if (latestInFlightBatch) {
            latestCapturedBatch = latestInFlightBatch;
            return latestInFlightBatch;
        }
        if (requestMeta) {
            const fallback = buildCaptureBatch(null, requestMeta, 'error-fallback', false);
            latestCapturedBatch = fallback;
            return fallback;
        }
        return null;
    }
}

/**
 * Install idempotent window.fetch tap using response.clone().
 * @param {object} handlers
 * @param {() => { openRouterFlex?: boolean, openRouterForceProviderFlex?: boolean }} [handlers.getOptions]
 * @param {() => string} [handlers.getFallbackSource]
 * @param {(info: { source: string, model: string, timestamp: Date }) => void} [handlers.onOutboundGeneration]
 * @param {(batch: object) => void} [handlers.onCaptureReady]
 */
export function installFetchTap({
    getOptions = () => ({}),
    getFallbackSource = () => 'unknown',
    onOutboundGeneration = null,
    onCaptureReady = null,
} = {}) {
    if (typeof window === 'undefined' || typeof window.fetch !== 'function') {
        return false;
    }
    if (fetchTapInstalled) return true;

    const originalFetch = window.fetch.bind(window);
    fetchTapInstalled = true;

    window.fetch = async function tutWrappedFetch(input, init) {
        const url = typeof input === 'string' ? input : input?.url || '';
        const shouldInspect = isGenerationUrl(url);
        let nextInit = init;
        let requestMeta = null;

        if (shouldInspect && init && typeof init.body === 'string') {
            try {
                const parsedBody = JSON.parse(init.body);
                const options = getOptions() || {};
                const flexResult = applyOpenRouterFlexToPayload(
                    parsedBody,
                    Boolean(options.openRouterFlex),
                    options.openRouterForceProviderFlex !== false,
                );

                if (flexResult.modified) {
                    nextInit = { ...init, body: JSON.stringify(flexResult.body) };
                }

                const source = normalizeSource(
                    parsedBody.chat_completion_source ||
                    (typeof getFallbackSource === 'function' ? getFallbackSource() : 'unknown'),
                );
                const model = stripRoutingVariant(parsedBody.model || 'unknown');

                requestMeta = {
                    source,
                    model,
                    customUrl: parsedBody.custom_url || null,
                    flexRequested: flexResult.flexRequested,
                };

                latestCapturedBatch = null;
                latestPendingCapturePromise = null;
                latestInFlightBatch = buildCaptureBatch(null, requestMeta, 'pending', false);

                if (typeof onOutboundGeneration === 'function') {
                    try {
                        onOutboundGeneration({ source, model, timestamp: new Date() });
                    } catch {
                        // Never block outbound generation
                    }
                }
            } catch {
                requestMeta = null;
            }
        }

        const response = await originalFetch(input, nextInit);

        if (shouldInspect && response && typeof response.clone === 'function') {
            const cloned = response.clone();
            const capturePromise = consumeClonedResponse(cloned, requestMeta).then((batch) => {
                if (batch && typeof onCaptureReady === 'function') {
                    onCaptureReady(batch);
                }
                return batch;
            });
            latestPendingCapturePromise = capturePromise;
        }

        return response;
    };

    return true;
}

/**
 * Wait briefly for any in-flight cloned response stream to finish parsing.
 * @param {number} [timeoutMs=1500]
 * @returns {Promise<object|null>}
 */
export async function awaitLatestCapture(timeoutMs = 1500) {
    if (!latestPendingCapturePromise) {
        return latestCapturedBatch || latestInFlightBatch;
    }
    const timeoutPromise = new Promise((resolve) => {
        setTimeout(() => resolve(latestCapturedBatch || latestInFlightBatch), timeoutMs);
    });
    const result = await Promise.race([latestPendingCapturePromise, timeoutPromise]);
    return result || latestCapturedBatch || latestInFlightBatch;
}

export function getLastCapture() {
    const snap = latestCapturedBatch || latestInFlightBatch;
    return snap ? { ...snap } : null;
}

export function resetCaptureState() {
    latestPendingCapturePromise = null;
    latestCapturedBatch = null;
    latestInFlightBatch = null;
}
