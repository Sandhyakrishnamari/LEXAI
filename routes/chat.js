// ── /api/chat ─────────────────────────────────────────────────
const express = require('express');
const { validateChat } = require('../middleware/validate');
const { buildChatPrompt } = require('../config/prompts');
const { getActiveProvider, generateText, streamText } = require('../config/ai');
const { optionalAuth } = require('../src/middleware/auth.ts');
const { appendConversationTurn } = require('../src/db/chatRepo.ts');
const { detectLanguage, retrieveRagContext } = require('../src/services/ragService.ts');

const router = express.Router();

function extractLastUserText(messages) {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      const c = messages[i].content;
      if (typeof c === 'string') return c;
      if (Array.isArray(c)) {
        return c.map((p) => (typeof p?.text === 'string' ? p.text : '')).join(' ').trim();
      }
    }
  }
  return '';
}

// ── POST /api/chat ────────────────────────────────────────────
router.post('/', optionalAuth, validateChat, async (req, res, next) => {
  try {
    const {
      messages,
      lang = 'en',
      state = 'Tamil Nadu',
      area = 'Contract Law',
      mode = 'explain',
      conversationId = null,
    } = req.body;

    const lastUserText = extractLastUserText(messages);
    const effectiveLang = detectLanguage(lastUserText, lang);
    const rag = await retrieveRagContext({
      query: lastUserText,
      state,
      area,
      userId: req.dbUser?.id ?? null,
    });

    const systemPrompt = buildChatPrompt({
      lang: effectiveLang,
      state,
      area,
      mode,
      ragContext: rag.promptContext,
    });
    const result = await generateText({ systemPrompt, messages });

    let savedMeta = null;
    if (req.dbUser && mode !== 'scan' && mode !== 'fir') {
      const parsedConvId = conversationId ? parseInt(String(conversationId), 10) : null;
      savedMeta = await appendConversationTurn(
        req.dbUser.id,
        Number.isInteger(parsedConvId) && parsedConvId > 0 ? parsedConvId : null,
        {
          userContent: lastUserText,
          assistantContent: result.text,
          state,
          practiceArea: area,
          mode,
          language: effectiveLang,
          citations: rag.chunks,
          modelUsed: result.model,
        }
      );
    }

    res.json({
      reply: result.text,
      inputTokens: result.inputTokens,
      outputTokens: result.outputTokens,
      model: result.model,
      citations: rag.chunks,
      ...(savedMeta || {}),
    });
  } catch (err) {
    next(err);
  }
});

// ── POST /api/chat/stream ─────────────────────────────────────
router.post('/stream', optionalAuth, validateChat, async (req, res, next) => {
  try {
    const active = getActiveProvider();
    if (!active.provider) {
      return res.status(503).json({
        error: 'AI API key is not configured. Please add GEMINI_API_KEY (or ANTHROPIC_API_KEY) in Settings > Secrets.',
      });
    }

    const {
      messages,
      lang = 'en',
      state = 'Tamil Nadu',
      area = 'Contract Law',
      mode = 'explain',
      conversationId = null,
    } = req.body;

    const lastUserText = extractLastUserText(messages);
    const effectiveLang = detectLanguage(lastUserText, lang);
    const rag = await retrieveRagContext({
      query: lastUserText,
      state,
      area,
      userId: req.dbUser?.id ?? null,
    });

    const systemPrompt = buildChatPrompt({
      lang: effectiveLang,
      state,
      area,
      mode,
      ragContext: rag.promptContext,
    });

    // Set SSE headers
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders();

    let fullText = '';

    await streamText({
      systemPrompt,
      messages,
      res,
      onDelta: (text) => {
        fullText += text;
        if (!res.writableEnded) {
          res.write(`data: ${JSON.stringify({ type: 'delta', text })}\n\n`);
        }
      },
      onDone: async (usage) => {
        let savedMeta = null;
        if (req.dbUser && fullText.trim()) {
          try {
            const parsedConvId = conversationId ? parseInt(String(conversationId), 10) : null;
            savedMeta = await appendConversationTurn(
              req.dbUser.id,
              Number.isInteger(parsedConvId) && parsedConvId > 0 ? parsedConvId : null,
              {
                userContent: lastUserText,
                assistantContent: fullText,
                state,
                practiceArea: area,
                mode,
                language: effectiveLang,
                citations: rag.chunks,
                modelUsed: active.model,
              }
            );
          } catch (saveErr) {
            console.error('Failed to persist streamed conversation turn:', saveErr);
          }
        }
        if (!res.writableEnded) {
          res.write(
            `data: ${JSON.stringify({
              type: 'done',
              inputTokens: usage.inputTokens,
              outputTokens: usage.outputTokens,
              citations: rag.chunks,
              ...(savedMeta || {}),
            })}\n\n`
          );
          res.end();
        }
      },
      onError: (err) => {
        if (!res.writableEnded) {
          res.write(
            `data: ${JSON.stringify({ type: 'error', message: err.message || 'AI streaming failed' })}\n\n`
          );
          res.end();
        }
      },
    });
  } catch (err) {
    if (!res.headersSent) {
      return next(err);
    }
    if (!res.writableEnded) {
      res.write(`data: ${JSON.stringify({ type: 'error', message: err.message || 'AI streaming failed' })}\n\n`);
      res.end();
    }
  }
});

module.exports = router;
