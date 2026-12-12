import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyOpenRouterFlexToPayload,
    extractUsageFromPayload,
    parseSSEUsage,
    resolveFlexFlag,
} from '../src/capture.js';

test('applyOpenRouterFlexToPayload appends :floor to standard OpenRouter models when enabled', () => {
    const base = { chat_completion_source: 'openrouter', model: 'openai/gpt-5.2' };

    const disabled = applyOpenRouterFlexToPayload(base, false);
    assert.equal(disabled.modified, false);
    assert.equal(disabled.body.model, 'openai/gpt-5.2');

    const enabled = applyOpenRouterFlexToPayload(base, true);
    assert.equal(enabled.modified, true);
    assert.equal(enabled.flexRequested, true);
    assert.equal(enabled.body.model, 'openai/gpt-5.2:floor');

    // Leaves :free / :nitro / :floor untouched
    const freeRes = applyOpenRouterFlexToPayload({ chat_completion_source: 'openrouter', model: 'deepseek/deepseek-v4:free' }, true);
    assert.equal(freeRes.modified, false);
    assert.equal(freeRes.body.model, 'deepseek/deepseek-v4:free');

    // Custom endpoint pointing to OpenRouter injects service_tier: flex
    const customRes = applyOpenRouterFlexToPayload({
        chat_completion_source: 'custom',
        custom_url: 'https://openrouter.ai/api/v1',
        custom_include_body: 'temperature: 0.7',
    }, true);
    assert.equal(customRes.modified, true);
    assert.equal(customRes.flexRequested, true);
    assert.match(customRes.body.custom_include_body, /service_tier:\s*flex/);
});

test('applyOpenRouterFlexToPayload prepends /flex tier slugs for explicit provider routing', () => {
    const withProviderOrder = applyOpenRouterFlexToPayload({
        chat_completion_source: 'openrouter',
        model: 'z-ai/glm-4.7',
        provider: { allow_fallbacks: false, order: ['DeepInfra'] },
    }, true);
    assert.equal(withProviderOrder.modified, true);
    assert.equal(withProviderOrder.body.model, 'z-ai/glm-4.7:floor');
    assert.deepEqual(withProviderOrder.body.provider, {
        allow_fallbacks: false,
        order: ['deepinfra/flex', 'DeepInfra'],
    });

    // Idempotent when already expanded or already has a variant suffix
    const alreadyExpanded = applyOpenRouterFlexToPayload({
        chat_completion_source: 'openrouter',
        model: 'z-ai/glm-4.7:floor',
        provider: { allow_fallbacks: false, order: ['deepinfra/flex', 'DeepInfra'] },
    }, true);
    assert.equal(alreadyExpanded.modified, false);
    assert.deepEqual(alreadyExpanded.body.provider.order, ['deepinfra/flex', 'DeepInfra']);

    // Expands SillyTavern's frontend array shape: `provider: ['DeepInfra']` + `allow_fallbacks: false`
    const withProviderArray = applyOpenRouterFlexToPayload({
        chat_completion_source: 'openrouter',
        model: 'z-ai/glm-4.7',
        provider: ['DeepInfra'],
        allow_fallbacks: false,
    }, true);
    assert.equal(withProviderArray.modified, true);
    assert.equal(withProviderArray.body.model, 'z-ai/glm-4.7:floor');
    assert.deepEqual(withProviderArray.body.provider, ['deepinfra/flex', 'DeepInfra']);
    assert.equal(withProviderArray.body.allow_fallbacks, false);

    // Expands SillyTavern openrouter_providers array and multi-word provider names
    const withStProviders = applyOpenRouterFlexToPayload({
        chat_completion_source: 'openrouter',
        model: 'z-ai/glm-4.7',
        openrouter_providers: ['DeepInfra', 'Google Vertex', 'deepinfra/fp8'],
    }, true);
    assert.equal(withStProviders.modified, true);
    assert.deepEqual(withStProviders.body.openrouter_providers, [
        'deepinfra/flex',
        'DeepInfra',
        'google-vertex/flex',
        'Google Vertex',
        'deepinfra/fp8',
    ]);

    // Expands provider.only so Flex endpoints aren't filtered out
    const withOnly = applyOpenRouterFlexToPayload({
        chat_completion_source: 'openrouter',
        model: 'z-ai/glm-4.7',
        provider: { only: ['DeepInfra'] },
    }, true);
    assert.equal(withOnly.modified, true);
    assert.deepEqual(withOnly.body.provider.only, ['deepinfra/flex', 'DeepInfra']);
});

test('resolveFlexFlag trusts explicit service_tier, checks cost when SSE omits it, and falls back to flexRequested', () => {
    // Explicit service_tier always wins
    assert.equal(resolveFlexFlag({ serviceTier: 'flex' }, { flexRequested: false }), true);
    assert.equal(resolveFlexFlag({ serviceTier: 'FLEX' }, { flexRequested: false }), true);
    assert.equal(resolveFlexFlag({ serviceTier: 'default' }, { flexRequested: true }), false);
    assert.equal(resolveFlexFlag({ serviceTier: 'priority' }, { flexRequested: true }), false);

    // When SSE omits service_tier and flex wasn't requested -> false
    assert.equal(resolveFlexFlag({ serviceTier: null }, { flexRequested: false }), false);
    assert.equal(resolveFlexFlag(null, { flexRequested: false }), false);

    // When SSE omits service_tier and flex WAS requested:
    // 1. Without distinct rates synced -> trusts flexRequested
    assert.equal(resolveFlexFlag({ serviceTier: null }, { flexRequested: true }), true);

    // 2. With distinct Standard vs Flex rates synced (GLM-4.7 DeepInfra: $0.40/$1.75 vs $0.32/$1.40):
    const glmPrice = {
        resolved: true,
        in: 0.40,
        cacheRead: 0.08,
        out: 1.75,
        flexIn: 0.32,
        flexCacheRead: 0.064,
        flexOut: 1.40,
    };
    // Actual Flex billed ($0.01053 for 24018 in / 2109 out) -> true
    assert.equal(
        resolveFlexFlag({ serviceTier: null, input: 24018, cachedInput: 0, output: 2109, cost: 0.010531976 }, { flexRequested: true }, glmPrice),
        true,
    );
    // Silent fallback to Standard billed ($0.01415 for 24018 in / 2678 out) -> false
    assert.equal(
        resolveFlexFlag({ serviceTier: null, input: 24018, cachedInput: 0, output: 2678, cost: 0.014150763 }, { flexRequested: true }, glmPrice),
        false,
    );
});

test('extractUsageFromPayload parses DeepSeek, OpenRouter, and Anthropic cache token formats', () => {
    // DeepSeek format
    const ds = extractUsageFromPayload({
        model: 'deepseek-flash',
        usage: {
            prompt_tokens: 12000,
            completion_tokens: 450,
            total_tokens: 12450,
            prompt_cache_hit_tokens: 10000,
            prompt_cache_miss_tokens: 2000,
        },
    });
    assert.equal(ds.input, 12000);
    assert.equal(ds.cachedInput, 10000);
    assert.equal(ds.output, 450);

    // OpenRouter format with upstream provider, service_tier, cost, and prompt_tokens_details
    const or = extractUsageFromPayload({
        model: 'deepseek/deepseek-v4-pro:floor',
        provider: 'DeepInfra',
        service_tier: 'flex',
        usage: {
            prompt_tokens: 10339,
            completion_tokens: 60,
            total_tokens: 10399,
            cost: 0.00142,
            prompt_tokens_details: {
                cached_tokens: 10318,
                cache_write_tokens: 0,
            },
        },
    });
    assert.equal(or.model, 'deepseek/deepseek-v4-pro');
    assert.equal(or.upstreamProvider, 'DeepInfra');
    assert.equal(or.serviceTier, 'flex');
    assert.equal(or.input, 10339);
    assert.equal(or.cachedInput, 10318);
    assert.equal(or.output, 60);
    assert.equal(or.cost, 0.00142);

    // Raw Anthropic Messages API shape (input_tokens excludes cache_read + cache_creation)
    const claude = extractUsageFromPayload({
        usage: {
            input_tokens: 500,
            cache_read_input_tokens: 4000,
            cache_creation_input_tokens: 1000,
            output_tokens: 250,
        },
    });
    assert.equal(claude.input, 5500);
    assert.equal(claude.cachedInput, 4000);
    assert.equal(claude.cacheWriteInput, 1000);
    assert.equal(claude.output, 250);
});

test('parseSSEUsage extracts final trailing usage, provider, and cost from SSE stream', () => {
    const sse = [
        'data: {"id":"1","provider":"Chutes","model":"deepseek/deepseek-v4-pro:floor","choices":[{"delta":{"content":"Hello"}}]}',
        'data: {"id":"1","choices":[{"delta":{"content":" world"}}]}',
        'data: {"id":"1","provider":"Chutes","service_tier":"flex","choices":[],"usage":{"prompt_tokens":5000,"completion_tokens":120,"total_tokens":5120,"cost":0.00091,"prompt_tokens_details":{"cached_tokens":4200}}}',
        'data: [DONE]',
    ].join('\n\n');

    const parsed = parseSSEUsage(sse);
    assert.ok(parsed);
    assert.equal(parsed.upstreamProvider, 'Chutes');
    assert.equal(parsed.serviceTier, 'flex');
    assert.equal(parsed.model, 'deepseek/deepseek-v4-pro');
    assert.equal(parsed.input, 5000);
    assert.equal(parsed.cachedInput, 4200);
    assert.equal(parsed.output, 120);
    assert.equal(parsed.cost, 0.00091);
});
