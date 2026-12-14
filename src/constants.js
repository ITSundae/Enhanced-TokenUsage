/**
 * Constants, provider/source mappings, and composite key helpers.
 */

export const EXTENSION_NAME = 'token-usage-tracker';
export const EXTENSION_DISPLAY_NAME = 'Token Usage Tracker';
export const EXTENSION_VERSION = '2.4.8';

export const DEFAULT_OPTIONS = {
    openRouterFlex: false,
    openRouterForceProviderFlex: true,
    peakNotifyMode: 'window', // 'window' | 'every' | 'off'
    chartMetric: 'tokens',    // 'tokens' | 'cost'
    chartRange: 30,           // 1 (24H) | 7 | 30 | 90 | 365
    wandCostPeriod: '1d',     // '1d' | 'session' | '7d' | '30d' | '365d'
    pricingAutoRefresh: 'daily', // 'daily' | 'weekly' | 'manual'
};

export const DEFAULT_FLOATING_PANEL = {
    isOpen: false,
    isMinimized: false,
    x: null,
    y: null,
    width: 640,
};

export const PERIOD_DEFS = [
    { key: 'session', statsKey: 'session', finKey: 'session', label: 'Session' },
    { key: 'today', statsKey: 'today', finKey: 'today', label: 'Today' },
    { key: 'week', statsKey: 'thisWeek', finKey: 'thisWeek', label: 'This Week' },
    { key: 'month', statsKey: 'thisMonth', finKey: 'thisMonth', label: 'This Month' },
    { key: 'year', statsKey: 'thisYear', finKey: 'thisYear', label: 'This Year' },
    { key: 'alltime', statsKey: 'allTime', finKey: 'allTime', label: 'All Time' },
];

export const DEFAULT_DISPLAY_SETTINGS = {
    showChart: true,
    visiblePeriods: {
        session: true,
        today: true,
        week: false,
        month: false,
        year: false,
        alltime: false,
    },
    providerGrouping: {},
    timeFormat: '12h',          // '12h' | '24h'
    monthFormat: 'short',       // 'short' | 'long'
    dateOrder: 'MDY',           // 'MDY' | 'DMY' | 'YMD'
    showCostTableDates: true,
    tableWeekday: 'short',      // 'off' | 'short' | 'long'
    tableDateStyle: 'human',    // 'human' | 'numerical'
    tableShowYear: false,
};

export const DEFAULT_PROVIDER_SETTINGS = {
    selectedQuotaProvider: 'chutes',
    deepseek: {
        bannerMode: 'peak_and_holiday', // 'peak_and_holiday' | 'peak_only' | 'always' | 'off'
        disablePeakPricing: false,
        promoEndBy: '',
    },
};

/**
 * Mapping of SillyTavern chat_completion_source / main_api slugs to display
 * labels, models.dev provider IDs, and subtle badge colors.
 */
export const SOURCE_METADATA = {
    deepseek: { label: 'DeepSeek', modelsDevId: 'deepseek', badgeColor: '#3b82f6' },
    openrouter: { label: 'OpenRouter', modelsDevId: 'openrouter', badgeColor: '#6366f1' },
    openai: { label: 'OpenAI', modelsDevId: 'openai', badgeColor: '#10b981' },
    claude: { label: 'Claude', modelsDevId: 'anthropic', badgeColor: '#d97706' },
    anthropic: { label: 'Claude', modelsDevId: 'anthropic', badgeColor: '#d97706' },
    makersuite: { label: 'Google AI Studio', modelsDevId: 'google', badgeColor: '#06b6d4' },
    vertexai: { label: 'Vertex AI', modelsDevId: 'google-vertex', badgeColor: '#0284c7' },
    mistralai: { label: 'Mistral', modelsDevId: 'mistral', badgeColor: '#f97316' },
    xai: { label: 'xAI', modelsDevId: 'xai', badgeColor: '#64748b' },
    groq: { label: 'Groq', modelsDevId: 'groq', badgeColor: '#ef4444' },
    cohere: { label: 'Cohere', modelsDevId: 'cohere', badgeColor: '#14b8a6' },
    fireworks: { label: 'Fireworks', modelsDevId: 'fireworks-ai', badgeColor: '#a855f7' },
    moonshot: { label: 'Moonshot', modelsDevId: 'moonshotai', badgeColor: '#0ea5e9' },
    perplexity: { label: 'Perplexity', modelsDevId: 'perplexity', badgeColor: '#22d3ee' },
    chutes: { label: 'Chutes', modelsDevId: 'chutes', badgeColor: '#ec4899' },
    minimax: { label: 'MiniMax', modelsDevId: 'minimax', badgeColor: '#8b5cf6' },
    zai: { label: 'Z.AI', modelsDevId: 'zai', badgeColor: '#6366f1' },
    siliconflow: { label: 'SiliconFlow', modelsDevId: 'siliconflow', badgeColor: '#7c3aed' },
    workers_ai: { label: 'Workers AI', modelsDevId: 'cloudflare-workers-ai', badgeColor: '#f59e0b' },
    workersai: { label: 'Workers AI', modelsDevId: 'cloudflare-workers-ai', badgeColor: '#f59e0b' },
    nanogpt: { label: 'NanoGPT', modelsDevId: 'nano-gpt', badgeColor: '#84cc16' },
    aimlapi: { label: 'AIMLAPI', modelsDevId: 'aimlapi', badgeColor: '#14b8a6' },
    azure_openai: { label: 'Azure OpenAI', modelsDevId: 'azure', badgeColor: '#2563eb' },
    pollinations: { label: 'Pollinations', modelsDevId: null, badgeColor: '#22c55e' },
    electronhub: { label: 'ElectronHub', modelsDevId: null, badgeColor: '#a855f7' },
    ai21: { label: 'AI21', modelsDevId: null, badgeColor: '#ec4899' },
    custom: { label: 'Custom', modelsDevId: null, badgeColor: '#94a3b8' },
    // Text completion & local backends
    kobold: { label: 'KoboldAI', modelsDevId: null, badgeColor: '#78716c' },
    koboldhorde: { label: 'AI Horde', modelsDevId: null, badgeColor: '#78716c' },
    horde: { label: 'AI Horde', modelsDevId: null, badgeColor: '#78716c' },
    textgenerationwebui: { label: 'TextGen WebUI', modelsDevId: null, badgeColor: '#78716c' },
    novel: { label: 'NovelAI', modelsDevId: null, badgeColor: '#a855f7' },
    llamacpp: { label: 'llama.cpp', modelsDevId: null, badgeColor: '#78716c' },
    ollama: { label: 'Ollama', modelsDevId: null, badgeColor: '#78716c' },
    vllm: { label: 'vLLM', modelsDevId: null, badgeColor: '#78716c' },
    tabby: { label: 'TabbyAPI', modelsDevId: null, badgeColor: '#78716c' },
    unknown: { label: 'Unknown', modelsDevId: null, badgeColor: '#64748b' },
};

/**
 * Local / free Text Completion backends and placeholder slugs excluded from
 * the paid API Provider Quota dropdown.
 */
export const QUOTA_EXCLUDED_SOURCES = new Set([
    'kobold',
    'koboldhorde',
    'horde',
    'textgenerationwebui',
    'llamacpp',
    'ollama',
    'vllm',
    'tabby',
    'unknown',
]);

/**
 * Normalize a provider/source slug.
 * @param {string|null|undefined} source
 * @returns {string}
 */
export function normalizeSource(source) {
    if (!source || typeof source !== 'string') return 'unknown';
    const clean = source.trim().toLowerCase();
    if (!clean) return 'unknown';
    if (clean === 'workersai') return 'workers_ai';
    if (clean === 'anthropic') return 'claude';
    if (clean === 'google') return 'makersuite';
    return clean;
}

/**
 * Strip transient OpenRouter request-time routing suffixes (e.g. :floor)
 * and live UI pipe suffixes while keeping catalog variants like :free.
 * @param {string|null|undefined} modelId
 * @returns {string}
 */
export function stripRoutingVariant(modelId) {
    if (!modelId || typeof modelId !== 'string') return 'unknown';
    let clean = modelId.split('|')[0].trim();
    clean = clean.replace(/:floor$/i, '').trim();
    return clean || 'unknown';
}

/**
 * Build a composite key "source::modelId".
 * If modelId already starts with "source::", normalizes both halves.
 * @param {string|null|undefined} source
 * @param {string|null|undefined} modelId
 * @returns {string}
 */
export function makeModelKey(source, modelId) {
    const rawModel = String(modelId || '').trim();
    if (rawModel.includes('::')) {
        const idx = rawModel.indexOf('::');
        const existingSource = normalizeSource(rawModel.slice(0, idx));
        const cleanModel = stripRoutingVariant(rawModel.slice(idx + 2));
        return `${existingSource}::${cleanModel}`;
    }
    const cleanSource = normalizeSource(source);
    const cleanModel = stripRoutingVariant(rawModel);
    return `${cleanSource}::${cleanModel}`;
}

/**
 * Parse a composite key "source::modelId" (or bare legacy modelId).
 * @param {string} compositeKey
 * @returns {{ source: string, sourceLabel: string, badgeColor: string, modelsDevId: string|null, modelId: string, displayLabel: string }}
 */
export function parseModelKey(compositeKey) {
    const raw = String(compositeKey || '').trim();
    let source = 'unknown';
    let modelId = raw || 'unknown';

    if (raw.includes('::')) {
        const idx = raw.indexOf('::');
        source = normalizeSource(raw.slice(0, idx));
        modelId = raw.slice(idx + 2).trim() || 'unknown';
    }

    const meta = SOURCE_METADATA[source] || {
        label: source === 'unknown' ? 'Unknown' : source.charAt(0).toUpperCase() + source.slice(1),
        modelsDevId: null,
        badgeColor: '#64748b',
    };

    return {
        source,
        sourceLabel: meta.label,
        badgeColor: meta.badgeColor,
        modelsDevId: meta.modelsDevId,
        modelId,
        displayLabel: source === 'unknown' ? modelId : `${meta.label} · ${modelId}`,
    };
}

/**
 * Infer a SillyTavern source slug for a legacy bare model ID during v1/v2 -> v3 migration.
 * @param {string} modelId
 * @returns {string}
 */
export function inferSourceFromLegacyModelId(modelId) {
    const raw = String(modelId || '').trim();
    if (!raw) return 'unknown';
    if (raw.includes('::')) {
        return normalizeSource(raw.slice(0, raw.indexOf('::')));
    }
    const lower = raw.toLowerCase();
    if (lower.includes('/')) {
        return 'openrouter';
    }
    if (/^deepseek[-_.]/.test(lower)) {
        return 'deepseek';
    }
    if (/^claude[-_.]/.test(lower)) {
        return 'claude';
    }
    if (/^(?:gpt[-_.]|chatgpt[-_.]|o[134](?:[-_.]|$))/.test(lower)) {
        return 'openai';
    }
    if (/^gemini[-_.]/.test(lower)) {
        return 'makersuite';
    }
    if (/^grok[-_.]/.test(lower)) {
        return 'xai';
    }
    if (/^(?:mistral|codestral|pixtral|ministral)[-_.]/.test(lower)) {
        return 'mistralai';
    }
    return 'unknown';
}
