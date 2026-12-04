// ── Unified AI Provider Helper (Gemini & Anthropic) ───────────
const Anthropic = require('@anthropic-ai/sdk');
const { GoogleGenAI } = require('@google/genai');
const config = require('./index');

const FALLBACK_GEMINI_MODEL = 'gemini-4-hydrogen';
const DEFAULT_TIMEOUT_MS = parseInt(process.env.AI_TIMEOUT_MS, 10) || 45000;
const DEFAULT_MAX_RETRIES = parseInt(process.env.AI_MAX_RETRIES, 10) || 2;

function redactSecrets(text) {
  return String(text || '')
    .replace(/AIza[0-9A-Za-z_-]{20,}/g, '[REDACTED_KEY]')
    .replace(/sk-ant-[0-9A-Za-z_-]{10,}/g, '[REDACTED_KEY]')
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]');
}

function getActiveProvider() {
  const geminiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || config.geminiApiKey;
  const anthropicKey = process.env.ANTHROPIC_API_KEY || config.anthropicApiKey;

  if (geminiKey && !geminiKey.includes('your-key-here')) {
    return { provider: 'gemini', apiKey: geminiKey, model: process.env.GEMINI_MODEL || config.geminiModel || 'gemini-2.5-flash' };
  }
  if (anthropicKey && !anthropicKey.includes('your-key-here')) {
    return { provider: 'anthropic', apiKey: anthropicKey, model: config.model };
  }
  return { provider: null, apiKey: null, model: null };
}

function toGeminiContents(messages) {
  return messages.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: Array.isArray(m.content)
      ? m.content.map((part) => {
          if ((part.type === 'image' || part.type === 'document') && part.source?.data) {
            return {
              inlineData: {
                mimeType: part.source.media_type || (part.type === 'document' ? 'application/pdf' : 'image/png'),
                data: part.source.data,
              },
            };
          }
          return { text: part.text || '' };
        })
      : [{ text: m.content }],
  }));
}

function extractGeminiChunkText(chunk) {
  if (typeof chunk?.text === 'string' && chunk.text.length > 0) {
    return chunk.text;
  }
  const parts = chunk?.candidates?.[0]?.content?.parts;
  if (Array.isArray(parts)) {
    return parts.map((p) => (typeof p.text === 'string' ? p.text : '')).join('');
  }
  return '';
}

function isModelNotFoundError(err) {
  const msg = String(err?.message || '').toLowerCase();
  const status = err?.statusCode || err?.status;
  return status === 404 || msg.includes('not_found') || msg.includes('model not found') || msg.includes('is not found') || msg.includes('not supported for generatecontent');
}

function isTransientError(err) {
  if (!err) return false;
  if (err.code === 'AI_TIMEOUT' || err.name === 'AbortError') return false;
  const status = err.statusCode || err.status;
  if ([429, 500, 502, 503, 504].includes(status)) {
    if (err.isConfigError || err.isEmptyResponse) return false;
    return true;
  }
  const msg = String(err.message || '').toLowerCase();
  return (
    msg.includes('rate limit') ||
    msg.includes('resource_exhausted') ||
    msg.includes('temporarily unavailable') ||
    msg.includes('overloaded') ||
    msg.includes('econnreset') ||
    msg.includes('etimedout') ||
    msg.includes('econnrefused') ||
    msg.includes('socket hang up') ||
    msg.includes('fetch failed') ||
    msg.includes('network')
  );
}

function sanitizeAiError(err) {
  if (!err) {
    const out = new Error('AI service failed. Please try again.');
    out.statusCode = 502;
    return out;
  }
  if (err.isSanitized) return err;

  const rawMsg = redactSecrets(err.message || '');
  const lower = rawMsg.toLowerCase();
  const status = err.statusCode || err.status;

  if (err.code === 'MISSING_API_KEY' || status === 503 && lower.includes('not configured')) {
    const out = new Error('AI API key is not configured. Please add GEMINI_API_KEY (or ANTHROPIC_API_KEY) in Settings > Secrets.');
    out.statusCode = 503;
    out.isConfigError = true;
    out.isSanitized = true;
    return out;
  }

  if (
    err.code === 'AI_TIMEOUT' ||
    err.name === 'AbortError' ||
    status === 504 ||
    lower.includes('timed out') ||
    lower.includes('etimedout')
  ) {
    const out = new Error('The AI service timed out while generating a response. Please try again.');
    out.statusCode = 504;
    out.code = 'AI_TIMEOUT';
    out.isSanitized = true;
    return out;
  }

  if (
    status === 401 ||
    status === 403 ||
    lower.includes('api_key_invalid') ||
    lower.includes('api key not valid') ||
    lower.includes('invalid api key') ||
    lower.includes('invalid x-api-key') ||
    lower.includes('authentication_error') ||
    lower.includes('permission_denied') ||
    lower.includes('unauthorized')
  ) {
    const out = new Error('AI API key is invalid or unauthorized. Please verify GEMINI_API_KEY (or ANTHROPIC_API_KEY) in Settings > Secrets.');
    out.statusCode = 503;
    out.code = 'INVALID_API_KEY';
    out.isConfigError = true;
    out.isSanitized = true;
    return out;
  }

  if (status === 429 || lower.includes('resource_exhausted') || lower.includes('quota') || lower.includes('rate limit')) {
    const out = new Error('AI service rate limit or quota reached. Please wait a moment and try again.');
    out.statusCode = 429;
    out.code = 'RATE_LIMIT';
    out.isSanitized = true;
    return out;
  }

  if (err.isEmptyResponse) {
    const out = new Error('No response was generated by the AI. Please rephrase your query or try again.');
    out.statusCode = 502;
    out.code = 'EMPTY_RESPONSE';
    out.isEmptyResponse = true;
    out.isSanitized = true;
    return out;
  }

  const out = new Error('The AI service is temporarily unavailable or returned an error. Please try again.');
  out.statusCode = status && status >= 400 && status < 600 ? status : 502;
  out.code = 'PROVIDER_ERROR';
  out.isSanitized = true;
  out.internalReason = rawMsg;
  return out;
}

function withTimeout(promise, ms = DEFAULT_TIMEOUT_MS, onTimeout) {
  let timer;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      if (typeof onTimeout === 'function') {
        try { onTimeout(); } catch (_) {}
      }
      const err = new Error('The AI service timed out while generating a response. Please try again.');
      err.statusCode = 504;
      err.code = 'AI_TIMEOUT';
      reject(err);
    }, ms);
  });
  return Promise.race([promise, timeoutPromise]).finally(() => clearTimeout(timer));
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function retryTransient(fn, { maxRetries = DEFAULT_MAX_RETRIES, baseDelayMs = 400 } = {}) {
  let lastErr;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return await fn(attempt);
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && isTransientError(err)) {
        await sleep(baseDelayMs * Math.pow(2, attempt));
        continue;
      }
      throw err;
    }
  }
  throw lastErr;
}

async function generateText({ systemPrompt, messages, responseMimeType, responseSchema, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const active = getActiveProvider();
  if (!active.provider) {
    const err = new Error('AI API key is not configured. Please add GEMINI_API_KEY (or ANTHROPIC_API_KEY) in Settings > Secrets.');
    err.statusCode = 503;
    err.code = 'MISSING_API_KEY';
    throw err;
  }

  if (active.provider === 'anthropic') {
    const anthropic = new Anthropic({ apiKey: active.apiKey });
    try {
      const response = await retryTransient(() =>
        withTimeout(
          anthropic.messages.create({
            model: active.model,
            max_tokens: config.maxTokens,
            system: systemPrompt,
            messages,
          }),
          timeoutMs
        )
      );
      const text = response.content?.[0]?.text || '';
      if (!text.trim()) {
        const err = new Error('No response was generated by the AI. Please try again.');
        err.statusCode = 502;
        err.isEmptyResponse = true;
        throw err;
      }
      return {
        text,
        inputTokens: response.usage?.input_tokens || 0,
        outputTokens: response.usage?.output_tokens || 0,
        model: response.model,
      };
    } catch (err) {
      throw sanitizeAiError(err);
    }
  }

  const ai = new GoogleGenAI({
    apiKey: active.apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });

  const genConfig = {
    systemInstruction: systemPrompt,
  };
  if (responseMimeType) genConfig.responseMimeType = responseMimeType;
  if (responseSchema) genConfig.responseSchema = responseSchema;

  const contents = toGeminiContents(messages);
  let usedModel = active.model;

  const callModel = (modelName) =>
    withTimeout(
      ai.models.generateContent({
        model: modelName,
        contents,
        config: genConfig,
      }),
      timeoutMs
    );

  let response;
  try {
    response = await retryTransient(async () => {
      try {
        return await callModel(usedModel);
      } catch (err) {
        if (usedModel !== FALLBACK_GEMINI_MODEL && isModelNotFoundError(err)) {
          usedModel = FALLBACK_GEMINI_MODEL;
          return await callModel(usedModel);
        }
        throw err;
      }
    });
  } catch (err) {
    throw sanitizeAiError(err);
  }

  const text = extractGeminiChunkText(response);
  if (!text.trim()) {
    const err = new Error('No response was generated by the AI. Please rephrase your query or try again.');
    err.statusCode = 502;
    err.isEmptyResponse = true;
    throw sanitizeAiError(err);
  }

  return {
    text,
    inputTokens: response.usageMetadata?.promptTokenCount || 0,
    outputTokens: response.usageMetadata?.candidatesTokenCount || 0,
    model: usedModel,
  };
}

async function streamText({ systemPrompt, messages, onDelta, onDone, onError, res, timeoutMs = DEFAULT_TIMEOUT_MS }) {
  const active = getActiveProvider();
  if (!active.provider) {
    const err = new Error('AI API key is not configured. Please add GEMINI_API_KEY (or ANTHROPIC_API_KEY) in Settings > Secrets.');
    err.statusCode = 503;
    err.code = 'MISSING_API_KEY';
    throw err;
  }

  if (active.provider === 'anthropic') {
    const anthropic = new Anthropic({ apiKey: active.apiKey });
    let finished = false;
    let emitted = false;
    const stream = anthropic.messages.stream({
      model: active.model,
      max_tokens: config.maxTokens,
      system: systemPrompt,
      messages,
    });

    const timer = setTimeout(() => {
      if (finished) return;
      finished = true;
      try { stream.abort(); } catch (_) {}
      const err = new Error('The AI service timed out while generating a response. Please try again.');
      err.statusCode = 504;
      err.code = 'AI_TIMEOUT';
      onError(sanitizeAiError(err));
    }, timeoutMs);

    stream.on('text', (text) => {
      if (finished || !text) return;
      emitted = true;
      onDelta(text);
    });
    stream.on('message', (msg) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (!emitted) {
        const emptyErr = new Error('No response was generated by the AI.');
        emptyErr.isEmptyResponse = true;
        onError(sanitizeAiError(emptyErr));
        return;
      }
      onDone({
        inputTokens: msg.usage?.input_tokens || 0,
        outputTokens: msg.usage?.output_tokens || 0,
      });
    });
    stream.on('error', (err) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      onError(sanitizeAiError(err));
    });
    if (res) {
      res.on('close', () => {
        if (!res.writableEnded && !finished) {
          finished = true;
          clearTimeout(timer);
          try { stream.abort(); } catch (_) {}
        }
      });
    }
    return;
  }

  const ai = new GoogleGenAI({
    apiKey: active.apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });

  let aborted = false;
  if (res) {
    res.on('close', () => {
      if (!res.writableEnded) aborted = true;
    });
  }

  const contents = toGeminiContents(messages);
  let usedModel = active.model;

  const consumeStream = async (modelName) => {
    let emitted = false;
    let usage = { inputTokens: 0, outputTokens: 0 };

    const run = async () => {
      const responseStream = await ai.models.generateContentStream({
        model: modelName,
        contents,
        config: {
          systemInstruction: systemPrompt,
        },
      });

      for await (const chunk of responseStream) {
        if (aborted) break;
        const t = extractGeminiChunkText(chunk);
        if (t) {
          emitted = true;
          onDelta(t);
        }
        if (chunk.usageMetadata) {
          usage = {
            inputTokens: chunk.usageMetadata.promptTokenCount || 0,
            outputTokens: chunk.usageMetadata.candidatesTokenCount || 0,
          };
        }
      }
      return { emitted, usage };
    };

    try {
      return await withTimeout(run(), timeoutMs, () => { aborted = true; });
    } catch (err) {
      err._emittedBeforeError = emitted;
      throw err;
    }
  };

  try {
    const result = await retryTransient(async () => {
      try {
        return await consumeStream(usedModel);
      } catch (err) {
        if (err._emittedBeforeError || aborted) throw err;
        if (usedModel !== FALLBACK_GEMINI_MODEL && isModelNotFoundError(err)) {
          usedModel = FALLBACK_GEMINI_MODEL;
          return await consumeStream(usedModel);
        }
        throw err;
      }
    });

    if (!aborted) {
      if (!result.emitted) {
        const emptyErr = new Error('No response was generated by the AI.');
        emptyErr.isEmptyResponse = true;
        onError(sanitizeAiError(emptyErr));
      } else {
        onDone(result.usage);
      }
    }
  } catch (err) {
    if (!aborted || err.code === 'AI_TIMEOUT') {
      onError(sanitizeAiError(err));
    }
  }
}

module.exports = {
  getActiveProvider,
  generateText,
  streamText,
  sanitizeAiError,
  redactSecrets,
  isTransientError,
  withTimeout,
  retryTransient,
};
