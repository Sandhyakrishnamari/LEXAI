// ── /api/quiz ─────────────────────────────────────────────────
const express = require('express');
const { Type } = require('@google/genai');
const { buildQuizPrompt } = require('../config/prompts');
const { generateText } = require('../config/ai');

const router = express.Router();

const QUIZ_SCHEMA = {
  type: Type.ARRAY,
  items: {
    type: Type.OBJECT,
    properties: {
      q: { type: Type.STRING, description: 'The multiple-choice question on Indian law.' },
      opts: {
        type: Type.ARRAY,
        items: { type: Type.STRING },
        description: 'Exactly 4 answer options.',
      },
      ans: { type: Type.INTEGER, description: '0-based index (0-3) of the correct option.' },
      exp: { type: Type.STRING, description: 'Concise explanation citing the relevant Indian Act, Article, or Section.' },
    },
    required: ['q', 'opts', 'ans', 'exp'],
  },
};

router.post('/', async (req, res, next) => {
  try {
    const { lang = 'en', topic = 'Indian Constitution, BNS 2023, and Consumer Rights' } = req.body || {};
    const systemPrompt = buildQuizPrompt({ lang, topic });

    const result = await generateText({
      systemPrompt,
      messages: [{ role: 'user', content: `Generate 5 fresh multiple-choice questions on: ${topic}.` }],
      responseMimeType: 'application/json',
      responseSchema: QUIZ_SCHEMA,
    });

    const parsed = JSON.parse(result.text.trim());
    if (!Array.isArray(parsed) || parsed.length === 0) {
      return res.status(502).json({ error: 'Quiz generation returned invalid data. Please try again.' });
    }

    const questions = parsed.slice(0, 5).map((item) => ({
      q: String(item.q || '').trim(),
      opts: Array.isArray(item.opts) ? item.opts.slice(0, 4).map(String) : [],
      ans: Number.isInteger(item.ans) && item.ans >= 0 && item.ans < 4 ? item.ans : 0,
      exp: String(item.exp || '').trim(),
    })).filter((q) => q.q && q.opts.length === 4);

    if (questions.length === 0) {
      return res.status(502).json({ error: 'Quiz generation returned incomplete questions.' });
    }

    res.json({ questions, model: result.model });
  } catch (err) {
    next(err);
  }
});

module.exports = router;
