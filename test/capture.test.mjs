import test from 'node:test';
import assert from 'node:assert/strict';
import {
    applyOpenRouterFlexToPayload,
    extractUsageFromPayload,
    parseSSEUsage,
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
