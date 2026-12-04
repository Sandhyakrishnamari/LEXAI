// ── /api/health ───────────────────────────────────────────────
const express = require('express');
const config  = require('../config');
const { getActiveProvider } = require('../config/ai');
const router  = express.Router();

router.get('/', (req, res) => {
  const active = getActiveProvider();
  res.json({
    status:    'ok',
    service:   'LexAI India Backend',
    version:   '1.0.0',
    provider:  active.provider,
    model:     active.model || config.geminiModel,
    env:       config.nodeEnv,
    timestamp: new Date().toISOString(),
    apiKeySet: !!active.provider,
  });
});

module.exports = router;
