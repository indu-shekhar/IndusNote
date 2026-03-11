#!/usr/bin/env node

/**
 * InduNote AI Proxy Server v1.0.0
 * 
 * A lightweight local proxy that routes AI requests from the InduNote
 * editor (index.html) to OpenAI and Anthropic APIs. Runs on 127.0.0.1
 * only for security. Normalizes streaming SSE responses into a unified
 * format consumable by the browser client.
 */

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const https = require('https');
const { URL } = require('url');
const { spawn, spawnSync } = require('child_process');

const app = express();

const PORT = parseInt(process.env.PORT, 10) || 3456;
const HOST = '127.0.0.1';
const VERSION = '1.0.0';

/* ================================================================
   MIDDLEWARE
   ================================================================ */

app.use(cors({
  origin: '*',
  methods: ['GET', 'POST', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  exposedHeaders: ['Content-Type']
}));

app.use(express.json({ limit: '2mb' }));

const limiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: {
      message: 'Rate limit exceeded. Maximum 60 requests per minute.',
      code: 'rate_limit_exceeded'
    }
  }
});

app.use(limiter);

/* ================================================================
   LOGGING UTILITIES
   ================================================================ */

const LOG_COLORS = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  dim: '\x1b[2m',
  bold: '\x1b[1m'
};

function timestamp() {
  return new Date().toISOString().replace('T', ' ').substring(0, 19);
}

function logRequest(provider, model, status, durationMs, extra) {
  let icon, color;
  if (status >= 500) {
    icon = '🔴';
    color = LOG_COLORS.red;
  } else if (status >= 400) {
    icon = '🟡';
    color = LOG_COLORS.yellow;
  } else {
    icon = '🟢';
    color = LOG_COLORS.green;
  }

  const parts = [
    `${LOG_COLORS.dim}[${timestamp()}]${LOG_COLORS.reset}`,
    icon,
    `${color}${status}${LOG_COLORS.reset}`,
    `${LOG_COLORS.cyan}${provider || '-'}${LOG_COLORS.reset}`,
    `${LOG_COLORS.bold}${model || '-'}${LOG_COLORS.reset}`,
    `${LOG_COLORS.dim}${durationMs}ms${LOG_COLORS.reset}`
  ];

  if (extra) {
    parts.push(`${LOG_COLORS.dim}${extra}${LOG_COLORS.reset}`);
  }

  console.log(parts.join(' '));
}

function logStream(provider, model, message) {
  console.log(
    `${LOG_COLORS.dim}[${timestamp()}]${LOG_COLORS.reset}`,
    '🔵',
    `${LOG_COLORS.blue}STREAM${LOG_COLORS.reset}`,
    `${LOG_COLORS.cyan}${provider}${LOG_COLORS.reset}`,
    `${LOG_COLORS.bold}${model}${LOG_COLORS.reset}`,
    `${LOG_COLORS.dim}${message}${LOG_COLORS.reset}`
  );
}

function sanitizeForLog(obj) {
  if (!obj) return obj;
  const sanitized = { ...obj };
  if (sanitized.apiKey) sanitized.apiKey = '***';
  if (sanitized.api_key) sanitized.api_key = '***';
  if (sanitized.GH_TOKEN) sanitized.GH_TOKEN = '***';
  if (sanitized.gh_token) sanitized.gh_token = '***';
  if (sanitized.token) sanitized.token = '***';
  return sanitized;
}

/* ================================================================
   HTTPS REQUEST HELPER
   ================================================================ */

/**
 * Makes an HTTPS request and returns the full response.
 * For streaming, returns the raw response object.
 */
function httpsRequest(urlString, options, body, streamMode) {
  return new Promise((resolve, reject) => {
    const url = new URL(urlString);

    const reqOptions = {
      hostname: url.hostname,
      port: url.port || 443,
      path: url.pathname + url.search,
      method: options.method || 'POST',
      headers: options.headers || {}
    };

    const req = https.request(reqOptions, (res) => {
      if (streamMode) {
        resolve(res);
        return;
      }

      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const responseBody = Buffer.concat(chunks).toString('utf8');
        let parsed;
        try {
          parsed = JSON.parse(responseBody);
        } catch (e) {
          parsed = { raw: responseBody };
        }
        resolve({ status: res.statusCode, headers: res.headers, body: parsed });
      });
      res.on('error', (err) => reject(err));
    });

    req.on('error', (err) => reject(err));
    req.setTimeout(120000, () => {
      req.destroy(new Error('Request timeout after 120 seconds'));
    });

    if (body) {
      req.write(typeof body === 'string' ? body : JSON.stringify(body));
    }
    req.end();
  });
}

/* ================================================================
   REQUEST BODY VALIDATION
   ================================================================ */

function validateChatRequest(body) {
  const errors = [];

  if (!body || typeof body !== 'object') {
    return ['Request body must be a JSON object.'];
  }

  if (!body.provider || !['openai', 'anthropic', 'copilot'].includes(body.provider)) {
    errors.push('Field "provider" must be "openai", "anthropic", or "copilot".');
  }

  if (!body.model || typeof body.model !== 'string') {
    errors.push('Field "model" must be a non-empty string.');
  }

  if (!Array.isArray(body.messages) || body.messages.length === 0) {
    errors.push('Field "messages" must be a non-empty array.');
  } else {
    for (let i = 0; i < body.messages.length; i++) {
      const msg = body.messages[i];
      if (!msg || typeof msg !== 'object') {
        errors.push(`messages[${i}] must be an object.`);
        continue;
      }
      if (!['system', 'user', 'assistant'].includes(msg.role)) {
        errors.push(`messages[${i}].role must be "system", "user", or "assistant".`);
      }
      if (typeof msg.content !== 'string') {
        errors.push(`messages[${i}].content must be a string.`);
      }
    }
  }

  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    errors.push('Field "stream" must be a boolean.');
  }

  if (body.maxTokens !== undefined) {
    if (typeof body.maxTokens !== 'number' || body.maxTokens < 1 || body.maxTokens > 128000) {
      errors.push('Field "maxTokens" must be a number between 1 and 128000.');
    }
  }

  if (body.temperature !== undefined) {
    if (typeof body.temperature !== 'number' || body.temperature < 0 || body.temperature > 2) {
      errors.push('Field "temperature" must be a number between 0 and 2.');
    }
  }

  return errors;
}

function validateModelsRequest(body) {
  const errors = [];

  if (!body || typeof body !== 'object') {
    return ['Request body must be a JSON object.'];
  }

  if (!body.provider || !['openai', 'anthropic', 'copilot'].includes(body.provider)) {
    errors.push('Field "provider" must be "openai", "anthropic", or "copilot".');
  }

  return errors;
}

/* ================================================================
   API KEY RESOLUTION
   ================================================================ */

function resolveApiKey(provider, bodyKey) {
  if (bodyKey && typeof bodyKey === 'string' && bodyKey.trim().length > 0) {
    return bodyKey.trim();
  }

  if (provider === 'openai' && process.env.OPENAI_API_KEY) {
    return process.env.OPENAI_API_KEY.trim();
  }

  if (provider === 'anthropic' && process.env.ANTHROPIC_API_KEY) {
    return process.env.ANTHROPIC_API_KEY.trim();
  }

  if (provider === 'copilot') {
    return resolveCopilotToken(bodyKey);
  }

  return null;
}

/* ================================================================
   OPENAI HELPERS
   ================================================================ */

function buildOpenAIRequest(model, messages, stream, maxTokens, temperature) {
  const body = {
    model: model,
    messages: messages.map(m => ({ role: m.role, content: m.content })),
    stream: stream
  };

  // Only set max_tokens if explicitly requested by caller.
  // Otherwise let OpenAI use model's default (no artificial cap).
  if (maxTokens && maxTokens > 0) body.max_tokens = maxTokens;
  if (temperature !== undefined && temperature !== null) body.temperature = temperature;

  if (stream) {
    body.stream_options = { include_usage: true };
  }

  return body;
}

async function handleOpenAINonStream(apiKey, model, messages, maxTokens, temperature) {
  const requestBody = buildOpenAIRequest(model, messages, false, maxTokens, temperature);

  const response = await httpsRequest(
    'https://api.openai.com/v1/chat/completions',
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      }
    },
    requestBody,
    false
  );

  if (response.status !== 200) {
    const errMsg = response.body?.error?.message || JSON.stringify(response.body);
    const errCode = response.body?.error?.code || response.body?.error?.type || 'unknown';
    return {
      error: true,
      status: response.status,
      body: {
        error: {
          message: errMsg,
          code: errCode,
          provider: 'openai'
        }
      }
    };
  }

  const content = response.body.choices?.[0]?.message?.content || '';
  const usage = response.body.usage || {};

  return {
    error: false,
    body: {
      content: content,
      model: response.body.model || model,
      provider: 'openai',
      usage: {
        inputTokens: usage.prompt_tokens || 0,
        outputTokens: usage.completion_tokens || 0
      }
    }
  };
}

async function handleOpenAIStream(apiKey, model, messages, maxTokens, temperature, res) {
  const requestBody = buildOpenAIRequest(model, messages, true, maxTokens, temperature);

  let upstreamRes;
  try {
    upstreamRes = await httpsRequest(
      'https://api.openai.com/v1/chat/completions',
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${apiKey}`,
          'Content-Type': 'application/json'
        }
      },
      requestBody,
      true
    );
  } catch (err) {
    res.write(`data: ${JSON.stringify({ type: 'error', message: 'Failed to connect to OpenAI API.' })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  if (upstreamRes.statusCode !== 200) {
    const chunks = [];
    upstreamRes.on('data', (chunk) => chunks.push(chunk));
    upstreamRes.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      let errMsg = 'OpenAI API error';
      try {
        const parsed = JSON.parse(body);
        errMsg = parsed.error?.message || errMsg;
      } catch (e) {
        errMsg = body.substring(0, 500);
      }
      res.write(`data: ${JSON.stringify({ type: 'error', message: errMsg })}\n\n`);
      res.write('n');
      res.end();
    });
    return;
  }

  let buffer = '';
  let tokenCount = 0;

  upstreamRes.on('data', (chunk) => {
    buffer += chunk.toString('utf8');

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data: ')) continue;

      const data = trimmed.slice(6);

      if (data === '[DONE]') {
        res.write(`data: ${JSON.stringify({ type: 'done', finishReason: 'stop' })}\n\n`);
        res.write('data: [DONE]\n\n');
        continue;
      }

      try {
        const parsed = JSON.parse(data);

        if (parsed.usage) {
          logStream('openai', model, `tokens: in=${parsed.usage.prompt_tokens || 0} out=${parsed.usage.completion_tokens || 0}`);
        }

        const delta = parsed.choices?.[0]?.delta;
        const finishReason = parsed.choices?.[0]?.finish_reason;

        if (delta && delta.content) {
          tokenCount++;
          res.write(`data: ${JSON.stringify({ type: 'content', text: delta.content })}\n\n`);
        }

        if (finishReason && finishReason !== 'null') {
          res.write(`data: ${JSON.stringify({ type: 'done', finishReason: finishReason })}\n\n`);
          res.write('data: [DONE]\n\n');
        }
      } catch (e) {
        // Skip unparseable lines
      }
    }
  });

  upstreamRes.on('end', () => {
    if (buffer.trim()) {
      const trimmed = buffer.trim();
      if (trimmed.startsWith('data: ') && trimmed.slice(6) === '[DONE]') {
        res.write(`data: ${JSON.stringify({ type: 'done', finishReason: 'stop' })}\n\n`);
        res.write('n');
      }
    }
    logStream('openai', model, `completed (${tokenCount} chunks)`);
    res.end();
  });

  upstreamRes.on('error', (err) => {
    res.write(`data: ${JSON.stringify({ type: 'error', message: err.message })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });

  res.on('close', () => {
    upstreamRes.destroy();
  });
}

/* ================================================================
   ANTHROPIC HELPERS
   ================================================================ */

function convertMessagesForAnthropic(messages) {
  let systemMessage = '';
  const converted = [];

  for (const msg of messages) {
    if (msg.role === 'system') {
      systemMessage += (systemMessage ? '\n\n' : '') + msg.content;
    } else {
      converted.push({ role: msg.role, content: msg.content });
    }
  }

  // Anthropic requires messages to start with a user message
  // and alternate user/assistant. Merge consecutive same-role messages.
  const merged = [];
  for (const msg of converted) {
    if (merged.length > 0 && merged[merged.length - 1].role === msg.role) {
      merged[merged.length - 1].content += '\n\n' + msg.content;
    } else {
      merged.push({ ...msg });
    }
  }

  // Ensure first message is from user
  if (merged.length > 0 && merged[0].role !== 'user') {
    merged.unshift({ role: 'user', content: '(continued conversation)' });
  }

  return { systemMessage, messages: merged };
}

function buildAnthropicRequest(model, messages, stream, maxTokens, temperature) {
  const { systemMessage, messages: converted } = convertMessagesForAnthropic(messages);

  // Anthropic REQUIRES max_tokens. If not provided, use model's maximum output capacity.
  // This removes artificial caps and lets the model produce full responses.
  const effectiveMaxTokens = maxTokens || getModelMaxOutput(model, 'anthropic');

  const body = {
    model: model,
    messages: converted,
    max_tokens: effectiveMaxTokens,
    stream: stream
  };

  if (systemMessage) {
    body.system = systemMessage;
  }

  if (temperature !== undefined && temperature !== null) {
    body.temperature = temperature;
  }

  return body;
}

async function handleAnthropicNonStream(apiKey, model, messages, maxTokens, temperature) {
  const requestBody = buildAnthropicRequest(model, messages, false, maxTokens, temperature);

  const response = await httpsRequest(
    'https://api.anthropic.com/v1/messages',
    {
      method: 'POST',
      headers: {
        'x-api-key': apiKey,
        'content-type': 'application/json',
        'anthropic-version': '2023-06-01'
      }
    },
    requestBody,
    false
  );

  if (response.status !== 200) {
    const errMsg = response.body?.error?.message || JSON.stringify(response.body);
    const errCode = response.body?.error?.type || 'unknown';
    return {
      error: true,
      status: response.status,
      body: {
        error: {
          message: errMsg,
          code: errCode,
          provider: 'anthropic'
        }
      }
    };
  }

  const content = response.body.content?.[0]?.text || '';
  const usage = response.body.usage || {};

  return {
    error: false,
    body: {
      content: content,
      model: response.body.model || model,
      provider: 'anthropic',
      usage: {
        inputTokens: usage.input_tokens || 0,
        outputTokens: usage.output_tokens || 0
      }
    }
  };
}

async function handleAnthropicStream(apiKey, model, messages, maxTokens, temperature, res) {
  const requestBody = buildAnthropicRequest(model, messages, true, maxTokens, temperature);

  let upstreamRes;
  try {
    upstreamRes = await httpsRequest(
      'https://api.anthropic.com/v1/messages',
      {
        method: 'POST',
        headers: {
          'x-api-key': apiKey,
          'content-type': 'application/json',
          'anthropic-version': '2023-06-01'
        }
      },
      requestBody,
      true
    );
  } catch (err) {
    res.write(`data: ${JSON.stringify({ type: 'error', message: 'Failed to connect to Anthropic API.' })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  if (upstreamRes.statusCode !== 200) {
    const chunks = [];
    upstreamRes.on('data', (chunk) => chunks.push(chunk));
    upstreamRes.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      let errMsg = 'Anthropic API error';
      try {
        const parsed = JSON.parse(body);
        errMsg = parsed.error?.message || errMsg;
      } catch (e) {
        errMsg = body.substring(0, 500);
      }
      res.write(`data: ${JSON.stringify({ type: 'error', message: errMsg })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
    return;
  }

  let buffer = '';
  let tokenCount = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  upstreamRes.on('data', (chunk) => {
    buffer += chunk.toString('utf8');

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    let currentEvent = null;

    for (const line of lines) {
      const trimmed = line.trim();

      if (trimmed.startsWith('event: ')) {
        currentEvent = trimmed.slice(7);
        continue;
      }

      if (!trimmed.startsWith('data: ')) continue;

      const data = trimmed.slice(6);

      try {
        const parsed = JSON.parse(data);

        if (currentEvent === 'message_start' || parsed.type === 'message_start') {
          if (parsed.message?.usage) {
            inputTokens = parsed.message.usage.input_tokens || 0;
          }
        } else if (currentEvent === 'content_block_delta' || parsed.type === 'content_block_delta') {
          const text = parsed.delta?.text;
          if (text) {
            tokenCount++;
            res.write(`data: ${JSON.stringify({ type: 'content', text: text })}\n\n`);
          }
        } else if (currentEvent === 'message_delta' || parsed.type === 'message_delta') {
          const stopReason = parsed.delta?.stop_reason;
          if (parsed.usage) {
            outputTokens = parsed.usage.output_tokens || 0;
          }
          if (stopReason) {
            logStream('anthropic', model, `tokens: in=${inputTokens} out=${outputTokens}`);
            res.write(`data: ${JSON.stringify({ type: 'done', finishReason: stopReason })}\n\n`);
            res.write('data: [DONE]\n\n');
          }
        } else if (currentEvent === 'message_stop' || parsed.type === 'message_stop') {
          // Final event — ensure we send DONE if not already sent
        } else if (currentEvent === 'error' || parsed.type === 'error') {
          const errMsg = parsed.error?.message || 'Stream error';
          res.write(`data: ${JSON.stringify({ type: 'error', message: errMsg })}\n\n`);
          res.write('data: [DONE]\n\n');
        }
      } catch (e) {
        // Skip unparseable lines
      }

      currentEvent = null;
    }
  });

  upstreamRes.on('end', () => {
    logStream('anthropic', model, `completed (${tokenCount} chunks)`);
    res.end();
  });

  upstreamRes.on('error', (err) => {
    res.write(`data: ${JSON.stringify({ type: 'error', message: err.message })}\n\n`);
    res.write('n');
    res.end();
  });

  res.on('close', () => {
    upstreamRes.destroy();
  });
}

/* ================================================================
   COPILOT HELPERS — GitHub Models API (OpenAI-compatible)
   Uses https://models.inference.ai.azure.com/chat/completions
   Token resolved from GH_TOKEN env or `gh auth token` CLI.
   ================================================================ */

const COPILOT_API_URL = 'https://models.inference.ai.azure.com/chat/completions';

let _cachedGHToken = null;
let _cachedGHTokenTime = 0;
const GH_TOKEN_CACHE_MS = 5 * 60 * 1000; // re-resolve every 5 min

function resolveCopilotToken(bodyKey) {
  // 1. Explicit key from request body
  if (bodyKey && typeof bodyKey === 'string' && bodyKey.trim().length > 0) {
    return bodyKey.trim();
  }

  // 2. GH_TOKEN env var
  if (process.env.GH_TOKEN) {
    return process.env.GH_TOKEN.trim();
  }

  // 3. Cached token from gh auth
  if (_cachedGHToken && (Date.now() - _cachedGHTokenTime) < GH_TOKEN_CACHE_MS) {
    return _cachedGHToken;
  }

  // 4. Try `gh auth token` (one-shot, fast)
  try {
    const result = spawnSync('gh', ['auth', 'token'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore']
    });
    if (result && result.status === 0 && result.stdout) {
      const token = result.stdout.trim();
      if (token.length > 0) {
        _cachedGHToken = token;
        _cachedGHTokenTime = Date.now();
        return token;
      }
    }
  } catch (e) {
    // gh not installed or not authenticated
  }

  return null;
}

const COPILOT_MODELS = [
  { id: 'claude-sonnet-4.6',       name: 'Claude Sonnet 4.6 (default)', provider: 'copilot' },
  { id: 'claude-sonnet-4.5',       name: 'Claude Sonnet 4.5',           provider: 'copilot' },
  { id: 'claude-haiku-4.5',        name: 'Claude Haiku 4.5',            provider: 'copilot' },
  { id: 'claude-opus-4.6',         name: 'Claude Opus 4.6',             provider: 'copilot' },
  { id: 'claude-opus-4.5',         name: 'Claude Opus 4.5',             provider: 'copilot' },
  { id: 'claude-sonnet-4',         name: 'Claude Sonnet 4',             provider: 'copilot' },
  { id: 'gemini-3-pro',            name: 'Gemini 3 Pro (Preview)',       provider: 'copilot' },
  { id: 'gpt-5.4',                 name: 'GPT-5.4',                     provider: 'copilot' },
  { id: 'gpt-5.3-codex',           name: 'GPT-5.3-Codex',               provider: 'copilot' },
  { id: 'gpt-5.2-codex',           name: 'GPT-5.2-Codex',               provider: 'copilot' },
  { id: 'gpt-5.2',                 name: 'GPT-5.2',                     provider: 'copilot' },
  { id: 'gpt-5.1-codex-max',       name: 'GPT-5.1-Codex-Max',           provider: 'copilot' },
  { id: 'gpt-5.1-codex',           name: 'GPT-5.1-Codex',               provider: 'copilot' },
  { id: 'gpt-5.1',                 name: 'GPT-5.1',                     provider: 'copilot' },
  { id: 'gpt-5.1-codex-mini',      name: 'GPT-5.1-Codex-Mini (Preview)', provider: 'copilot' },
  { id: 'gpt-5-mini',              name: 'GPT-5 mini',                  provider: 'copilot' },
  { id: 'gpt-4.1',                 name: 'GPT-4.1',                     provider: 'copilot' },
];

/* ================================================================
   SMART TRUNCATION HELPERS
   Industry-standard context window management:
   - Accurate token estimation (tiktoken-like heuristic)
   - Provider/model-aware context limits
   - Priority-based message compression (system > recent > old)
   - Extractive summarization for history compaction
   - Maximize context usage while staying under limits
   ================================================================ */

/**
 * Estimate tokens from a string using improved heuristics.
 * Uses ~3.5 chars/token for English (closer to tiktoken avg).
 * Accounts for whitespace, punctuation, and code patterns.
 */
function estimateTokensFromString(s) {
  if (!s) return 0;
  // More accurate: ~3.5 chars per token for mixed content
  // Code tends to be ~4 chars/token, prose ~3.2 chars/token
  const hasCode = /```|\bfunction\b|\bconst\b|\blet\b|=>|\{.*\}/.test(s);
  const charsPerToken = hasCode ? 4 : 3.5;
  return Math.ceil(s.length / charsPerToken);
}

function estimateMessagesTokens(messages) {
  let total = 0;
  for (const m of messages) {
    total += estimateTokensFromString(m.content || '');
    // Per-message overhead: role token + formatting (~4 tokens)
    total += 4;
  }
  return total;
}

/**
 * Get model's context window limit (input tokens).
 * These are the INPUT context limits — we use nearly all of it.
 */
function getModelContextLimit(modelId, provider) {
  if (!modelId) return 8192;
  const id = modelId.toLowerCase();

  // OpenAI models
  if (provider === 'openai') {
    if (id.includes('gpt-4o') || id.includes('gpt-4-turbo')) return 128000;
    if (id.includes('gpt-4-32k')) return 32768;
    if (id.includes('gpt-4')) return 8192;
    if (id.includes('gpt-3.5-turbo-16k')) return 16384;
    if (id.includes('gpt-3.5')) return 4096;
    if (id.includes('o1') || id.includes('o3')) return 128000;
    return 8192;
  }

  // Anthropic models
  if (provider === 'anthropic') {
    if (id.includes('claude-3') || id.includes('claude-sonnet-4')) return 200000;
    if (id.includes('claude-2')) return 100000;
    return 100000;
  }

  // Copilot/GitHub Models — varied by underlying model
  // IMPORTANT: check 'mini' BEFORE broader 'gpt-5' to avoid false matches
  if (provider === 'copilot') {
    if (id.includes('mini')) return 4000;   // gpt-5-mini, gpt-5.1-codex-mini — hard 4K limit
    if (id.includes('claude')) return 200000;
    if (id.includes('gemini')) return 128000;
    if (id.includes('gpt-5') || id.includes('gpt5')) return 128000;
    if (id.includes('gpt-4')) return 128000;
    if (id.includes('codex')) return 64000;
    return 64000;
  }

  return 8192;
}

/**
 * Get model's maximum output tokens.
 * Used for Anthropic which requires max_tokens.
 */
function getModelMaxOutput(modelId, provider) {
  if (!modelId) return 8192;
  const id = modelId.toLowerCase();

  if (provider === 'anthropic') {
    // Claude 3+ models support up to 8192 output tokens
    // Claude 3.5 Sonnet and newer support even more
    if (id.includes('claude-3-5') || id.includes('claude-sonnet-4')) return 8192;
    if (id.includes('claude-3')) return 4096;
    return 4096;
  }

  // For other providers, we don't set output limits
  return 16384;
}

/**
 * Priority-based message compression.
 * Preserves: 1) System prompts, 2) Recent conversation, 3) Summarized history
 */
function compressMessages(messages, targetTokenBudget) {
  if (!Array.isArray(messages) || messages.length === 0) return messages;
  if (targetTokenBudget <= 0) return messages.slice(-2);

  // Separate by role priority
  const systemMsgs = messages.filter(m => m.role === 'system');
  const nonSystem = messages.filter(m => m.role !== 'system');

  // Calculate system message tokens (always preserved)
  const systemTokens = estimateMessagesTokens(systemMsgs);
  const budgetForConversation = Math.max(100, targetTokenBudget - systemTokens);

  // If just system messages exceed budget, truncate them
  if (systemTokens > targetTokenBudget) {
    const truncatedSystem = systemMsgs.map(m => ({
      ...m,
      content: m.content.slice(0, Math.floor(targetTokenBudget * 3.5 / systemMsgs.length))
    }));
    return truncatedSystem.concat(nonSystem.slice(-1));
  }

  // Determine how many recent messages to keep (adaptive)
  // More budget = more recent messages preserved
  const minRecent = 2;
  const maxRecent = Math.min(10, nonSystem.length);
  let keepRecent = Math.max(minRecent, Math.min(maxRecent, Math.floor(budgetForConversation / 500)));

  // Try progressively fewer recent messages until we fit
  while (keepRecent >= minRecent) {
    const recent = nonSystem.slice(-keepRecent);
    const older = nonSystem.slice(0, Math.max(0, nonSystem.length - keepRecent));

    // Build extractive summary of older messages
    let summaryContent = '';
    if (older.length > 0) {
      const snippets = [];
      // Allocate chars per old message based on remaining budget
      const olderBudget = budgetForConversation - estimateMessagesTokens(recent);
      const charsPerMsg = Math.max(50, Math.floor((olderBudget * 3.5) / Math.max(1, older.length)));

      for (const m of older) {
        const text = (m.content || '').replace(/\s+/g, ' ').trim();
        if (!text) continue;
        // Extract key content: beginning and end (most informative parts)
        let snippet = text.slice(0, Math.floor(charsPerMsg * 0.7));
        if (text.length > charsPerMsg) {
          snippet += '...' + text.slice(-Math.floor(charsPerMsg * 0.25));
        }
        snippets.push(`[${m.role}]: ${snippet}`);
      }
      summaryContent = snippets.join('\n');
    }

    // Build candidate message list
    const summaryMsg = summaryContent
      ? [{ role: 'system', content: `Prior conversation (condensed):\n${summaryContent}` }]
      : [];
    const candidate = [].concat(systemMsgs, summaryMsg, recent);
    const candidateTokens = estimateMessagesTokens(candidate);

    if (candidateTokens <= targetTokenBudget) {
      return candidate;
    }

    // If still over, try shrinking summary
    if (summaryContent && candidateTokens > targetTokenBudget) {
      const overBy = candidateTokens - targetTokenBudget;
      const charsToRemove = Math.ceil(overBy * 3.5);
      const newSummary = summaryContent.slice(0, Math.max(50, summaryContent.length - charsToRemove));
      const shrunkCandidate = [].concat(
        systemMsgs,
        newSummary ? [{ role: 'system', content: `Prior conversation (condensed):\n${newSummary}` }] : [],
        recent
      );
      if (estimateMessagesTokens(shrunkCandidate) <= targetTokenBudget) {
        return shrunkCandidate;
      }
    }

    keepRecent--;
  }

  // Last resort: just system + last 2 messages
  const lastResort = [].concat(systemMsgs, nonSystem.slice(-2));
  // If even this is too big, truncate content
  if (estimateMessagesTokens(lastResort) > targetTokenBudget) {
    return lastResort.map(m => ({
      ...m,
      content: m.content.slice(0, Math.floor(targetTokenBudget * 3.5 / lastResort.length))
    }));
  }
  return lastResort;
}

/**
 * Smart truncation entry point.
 * Automatically fits messages within model's context limit.
 * Uses nearly the full context window (reserves minimal space for response metadata).
 */
function smartTruncateMessages(modelId, messages, provider, reserveForOverhead = 100) {
  try {
    const contextLimit = getModelContextLimit(modelId, provider);
    // Use nearly all context — only reserve small overhead for response framing
    const allowedForInput = Math.max(500, contextLimit - reserveForOverhead);

    const currentTokens = estimateMessagesTokens(messages);
    if (currentTokens <= allowedForInput) {
      return messages; // Already fits
    }

    // Compress to fit
    const compressed = compressMessages(messages, allowedForInput);
    return compressed;
  } catch (e) {
    // On error, return recent messages only
    return messages.slice(-4);
  }
}


function buildCopilotRequest(model, messages, stream, maxTokens, temperature) {
  const body = {
    model: model,
    messages: messages.map(m => ({ role: m.role, content: m.content })),
    stream: stream
  };
  // Do NOT set any max_completion_tokens by default — let the model
  // decide its own limits. If callers explicitly need to set a hard
  // limit, add that at the client level and modify this function
  // intentionally. (Per design, backend must not force limits.)
  if (temperature !== undefined && temperature !== null) body.temperature = temperature;

  if (stream) {
    body.stream_options = { include_usage: true };
  }

  return body;
}

async function handleCopilotNonStream(token, model, messages, maxTokens, temperature) {
  const requestBody = buildCopilotRequest(model, messages, false, maxTokens, temperature);

  const response = await httpsRequest(
    COPILOT_API_URL,
    {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    },
    requestBody,
    false
  );

  if (response.status !== 200) {
    const errMsg = response.body?.error?.message || JSON.stringify(response.body);
    const errCode = response.body?.error?.code || response.body?.error?.type || 'unknown';
    return {
      error: true,
      status: response.status,
      body: {
        error: {
          message: errMsg,
          code: errCode,
          provider: 'copilot'
        }
      }
    };
  }

  const content = response.body.choices?.[0]?.message?.content || '';
  const usage = response.body.usage || {};

  return {
    error: false,
    body: {
      content: content,
      model: response.body.model || model,
      provider: 'copilot',
      usage: {
        inputTokens: usage.prompt_tokens || 0,
        outputTokens: usage.completion_tokens || 0
      }
    }
  };
}

async function handleCopilotStream(token, model, messages, maxTokens, temperature, res) {
  const requestBody = buildCopilotRequest(model, messages, true, maxTokens, temperature);

  let upstreamRes;
  try {
    upstreamRes = await httpsRequest(
      COPILOT_API_URL,
      {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json'
        }
      },
      requestBody,
      true
    );
  } catch (err) {
    res.write(`data: ${JSON.stringify({ type: 'error', message: 'Failed to connect to GitHub Models API.' })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
    return;
  }

  if (upstreamRes.statusCode !== 200) {
    const chunks = [];
    upstreamRes.on('data', (chunk) => chunks.push(chunk));
    upstreamRes.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      let errMsg = 'GitHub Models API error';
      try {
        const parsed = JSON.parse(body);
        errMsg = parsed.error?.message || errMsg;
      } catch (e) {
        errMsg = body.substring(0, 500);
      }
      res.write(`data: ${JSON.stringify({ type: 'error', message: errMsg })}\n\n`);
      res.write('data: [DONE]\n\n');
      res.end();
    });
    return;
  }

  let buffer = '';
  let tokenCount = 0;

  upstreamRes.on('data', (chunk) => {
    buffer += chunk.toString('utf8');

    const lines = buffer.split('\n');
    buffer = lines.pop() || '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed || !trimmed.startsWith('data: ')) continue;

      const data = trimmed.slice(6);

      if (data === '[DONE]') {
        res.write(`data: ${JSON.stringify({ type: 'done', finishReason: 'stop' })}\n\n`);
        res.write('data: [DONE]\n\n');
        continue;
      }

      try {
        const parsed = JSON.parse(data);

        if (parsed.usage) {
          logStream('copilot', model, `tokens: in=${parsed.usage.prompt_tokens || 0} out=${parsed.usage.completion_tokens || 0}`);
        }

        const delta = parsed.choices?.[0]?.delta;
        const finishReason = parsed.choices?.[0]?.finish_reason;

        if (delta && delta.content) {
          tokenCount++;
          res.write(`data: ${JSON.stringify({ type: 'content', text: delta.content })}\n\n`);
        }

        if (finishReason && finishReason !== 'null') {
          res.write(`data: ${JSON.stringify({ type: 'done', finishReason: finishReason })}\n\n`);
          res.write('data: [DONE]\n\n');
        }
      } catch (e) {
        // Skip unparseable lines
      }
    }
  });

  upstreamRes.on('end', () => {
    if (buffer.trim()) {
      const trimmed = buffer.trim();
      if (trimmed.startsWith('data: ') && trimmed.slice(6) === '[DONE]') {
        res.write(`data: ${JSON.stringify({ type: 'done', finishReason: 'stop' })}\n\n`);
        res.write('data: [DONE]\n\n');
      }
    }
    logStream('copilot', model, `completed (${tokenCount} chunks)`);
    res.end();
  });

  upstreamRes.on('error', (err) => {
    res.write(`data: ${JSON.stringify({ type: 'error', message: err.message })}\n\n`);
    res.write('data: [DONE]\n\n');
    res.end();
  });

  res.on('close', () => {
    upstreamRes.destroy();
  });
}

/* ================================================================
   OPENAI MODELS FETCHER
   ================================================================ */

async function fetchOpenAIModels(apiKey) {
  const response = await httpsRequest(
    'https://api.openai.com/v1/models',
    {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${apiKey}`
      }
    },
    null,
    false
  );

  if (response.status !== 200) {
    return {
      error: true,
      status: response.status,
      body: {
        error: {
          message: response.body?.error?.message || 'Failed to fetch models',
          code: response.body?.error?.code || 'unknown',
          provider: 'openai'
        }
      }
    };
  }

  const chatModels = (response.body.data || [])
    .filter(m => {
      const id = m.id;
      return (
        id.startsWith('gpt-4') ||
        id.startsWith('gpt-3.5') ||
        id.startsWith('o1') ||
        id.startsWith('o3') ||
        id.startsWith('chatgpt')
      ) && !id.includes('instruct') && !id.includes('vision') && !id.includes('audio');
    })
    .map(m => ({
      id: m.id,
      name: m.id,
      provider: 'openai'
    }))
    .sort((a, b) => a.id.localeCompare(b.id));

  return {
    error: false,
    body: {
      models: chatModels,
      provider: 'openai'
    }
  };
}

/* ================================================================
   ROUTES
   ================================================================ */

/* ---------- GET /health ---------- */

app.get('/health', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json({
    status: 'ok',
    version: VERSION,
    timestamp: new Date().toISOString()
  });
});

/* ---------- POST /v1/chat ---------- */

app.post('/v1/chat', async (req, res) => {
  const startTime = Date.now();
  const body = req.body;

  // Validate request
  const errors = validateChatRequest(body);
  if (errors.length > 0) {
    const duration = Date.now() - startTime;
    logRequest(body?.provider, body?.model, 400, duration, errors[0]);
    return res.status(400).json({
      error: {
        message: errors.join(' '),
        code: 'invalid_request'
      }
    });
  }

  const { provider, model, stream, maxTokens, temperature } = body;
  const shouldStream = stream !== false;
  // allow messages to be re-evaluated/truncated for upstream provider limits
  let messages = body.messages;
  // Apply smart truncation to fit within model's context window (provider-aware)
  messages = smartTruncateMessages(model, messages, provider);

  // Resolve API key (copilot resolves its own token via gh CLI)
  const apiKey = resolveApiKey(provider, body.apiKey);
  if (!apiKey) {
    const duration = Date.now() - startTime;
    logRequest(provider, model, 401, duration, 'No API key');
    const hint = provider === 'copilot'
      ? 'No GitHub token found. Run "gh auth login" or set GH_TOKEN in .env.'
      : `No API key provided for ${provider}. Pass "apiKey" in the request body or set ${provider === 'openai' ? 'OPENAI_API_KEY' : 'ANTHROPIC_API_KEY'} in .env file.`;
    return res.status(401).json({
      error: {
        message: hint,
        code: 'missing_api_key',
        provider: provider
      }
    });
  }

  try {
    if (shouldStream) {
      // Set SSE headers
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.flushHeaders();

      logStream(provider, model, 'started');

      if (provider === 'openai') {
        await handleOpenAIStream(apiKey, model, messages, maxTokens, temperature, res);
      } else if (provider === 'anthropic') {
        await handleAnthropicStream(apiKey, model, messages, maxTokens, temperature, res);
      } else if (provider === 'copilot') {
        await handleCopilotStream(apiKey, model, messages, maxTokens, temperature, res);
      } else {
        res.write(`data: ${JSON.stringify({ type: 'error', message: 'Unsupported provider for streaming' })}\n\n`);
        res.write('data: [DONE]\n\n');
      }

      const duration = Date.now() - startTime;
      logRequest(provider, model, 200, duration, 'stream');

    } else {
      let result;

      if (provider === 'openai') {
        result = await handleOpenAINonStream(apiKey, model, messages, maxTokens, temperature);
      } else if (provider === 'anthropic') {
        result = await handleAnthropicNonStream(apiKey, model, messages, maxTokens, temperature);
      } else if (provider === 'copilot') {
        result = await handleCopilotNonStream(apiKey, model, messages, maxTokens, temperature);
      } else {
        return res.status(400).json({ error: { message: 'Unsupported provider', code: 'unsupported_provider' } });
      }

      const duration = Date.now() - startTime;

      if (result.error) {
        logRequest(provider, model, result.status, duration, result.body.error.message.substring(0, 80));
        return res.status(result.status).json(result.body);
      }

      const usageStr = result.body.usage
        ? `in=${result.body.usage.inputTokens} out=${result.body.usage.outputTokens}`
        : '';
      logRequest(provider, model, 200, duration, usageStr);
      return res.json(result.body);
    }
  } catch (err) {
    const duration = Date.now() - startTime;
    logRequest(provider, model, 502, duration, err.message);

    if (!res.headersSent) {
      return res.status(502).json({
        error: {
          message: `Failed to connect to ${provider} API: ${err.message}`,
          code: 'upstream_connection_error',
          provider: provider
        }
      });
    } else {
      // Streaming mode — try to send error event
      try {
        res.write(`data: ${JSON.stringify({ type: 'error', message: err.message })}\n\n`);
        res.write('data: [DONE]\n\n');
      } catch (e) {
        // Response already closed
      }
      res.end();
    }
  }
});

/* ---------- POST /v1/models ---------- */

app.post('/v1/models', async (req, res) => {
  const startTime = Date.now();
  const body = req.body;

  const errors = validateModelsRequest(body);
  if (errors.length > 0) {
    const duration = Date.now() - startTime;
    logRequest(body?.provider, null, 400, duration, errors[0]);
    return res.status(400).json({
      error: {
        message: errors.join(' '),
        code: 'invalid_request'
      }
    });
  }

  const { provider } = body;

  if (provider === 'anthropic') {
    const duration = Date.now() - startTime;
    logRequest('anthropic', null, 200, duration, 'hardcoded models');
    return res.json({
      models: [
        { id: 'claude-sonnet-4-20250514', name: 'Claude Sonnet 4', provider: 'anthropic' },
        { id: 'claude-3-5-haiku-20241022', name: 'Claude 3.5 Haiku', provider: 'anthropic' },
        { id: 'claude-3-opus-20240229', name: 'Claude 3 Opus', provider: 'anthropic' }
      ],
      provider: 'anthropic'
    });
  }

  if (provider === 'copilot') {
    const duration = Date.now() - startTime;
    logRequest('copilot', null, 200, duration, `${COPILOT_MODELS.length} models`);
    return res.json({
      models: COPILOT_MODELS,
      provider: 'copilot'
    });
  }

  // OpenAI — fetch live models
  const apiKey = resolveApiKey(provider, body.apiKey);
  if (!apiKey) {
    const duration = Date.now() - startTime;
    logRequest('openai', null, 401, duration, 'No API key for model list');
    return res.status(401).json({
      error: {
        message: 'No API key provided for OpenAI. Pass "apiKey" in the request body or set OPENAI_API_KEY in .env.',
        code: 'missing_api_key',
        provider: 'openai'
      }
    });
  }

  try {
    const result = await fetchOpenAIModels(apiKey);
    const duration = Date.now() - startTime;

    if (result.error) {
      logRequest('openai', null, result.status, duration, 'model fetch failed');
      return res.status(result.status).json(result.body);
    }

    logRequest('openai', null, 200, duration, `${result.body.models.length} models`);
    return res.json(result.body);

  } catch (err) {
    const duration = Date.now() - startTime;
    logRequest('openai', null, 502, duration, err.message);
    return res.status(502).json({
      error: {
        message: `Failed to fetch OpenAI models: ${err.message}`,
        code: 'upstream_connection_error',
        provider: 'openai'
      }
    });
  }
});

/* ---------- 404 Catch-all ---------- */

app.use((req, res) => {
  res.status(404).json({
    error: {
      message: `Route ${req.method} ${req.path} not found. Available: GET /health, POST /v1/chat, POST /v1/models`,
      code: 'not_found'
    }
  });
});

/* ---------- Global Error Handler ---------- */

app.use((err, req, res, next) => {
  console.error(`${LOG_COLORS.red}[ERROR]${LOG_COLORS.reset}`, err.message);
  if (!res.headersSent) {
    res.status(500).json({
      error: {
        message: 'Internal server error',
        code: 'internal_error'
      }
    });
  }
});

/* ================================================================
   STARTUP
   ================================================================ */

function printStartupBanner() {
  const hasOpenAI = !!process.env.OPENAI_API_KEY;
  const hasAnthropic = !!process.env.ANTHROPIC_API_KEY;

  console.log('');
  console.log('  ╔══════════════════════════════════════════════╗');
  console.log('  ║          InduNote AI Proxy v1.0.0           ║');
  console.log('  ║──────────────────────────────────────────────║');
  console.log('  ║  Status:  ✅ Running                         ║');
  console.log(`  ║  Port:    ${String(PORT).padEnd(35)}║`);
  console.log(`  ║  URL:     http://localhost:${String(PORT).padEnd(19)}║`);
  console.log('  ║──────────────────────────────────────────────║');
  console.log('  ║  Endpoints:                                  ║');
  console.log('  ║    GET  /health    - Health check            ║');
  console.log('  ║    POST /v1/chat   - AI chat completion      ║');
  console.log('  ║    POST /v1/models - List models             ║');
  console.log('  ║──────────────────────────────────────────────║');
  console.log('  ║  Open index.html in your browser to start!   ║');
  console.log('  ╚══════════════════════════════════════════════╝');
  console.log('');
  const copilotToken = resolveCopilotToken();
  console.log(`  ENV Keys: OpenAI [${hasOpenAI ? '✅' : '❌'}]  Anthropic [${hasAnthropic ? '✅' : '❌'}]  Copilot [${copilotToken ? '✅ (token found)' : '❌ run: gh auth login'}]`);
  console.log('');
}

app.listen(PORT, HOST, () => {
  printStartupBanner();
});