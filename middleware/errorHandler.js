// ── Centralised Error Handler ─────────────────────────────────
const { redactSecrets } = require('../config/ai');

function errorHandler(err, req, res, next) {
  const code = err.statusCode || err.status;
  const safeLogMsg = redactSecrets(err.internalReason || err.message || 'Unknown error');

  if (code === 503 || code === 429) {
    console.warn(`[${new Date().toISOString()}] WARN (${code}):`, safeLogMsg);
  } else {
    console.error(`[${new Date().toISOString()}] ERROR (${code || 500}):`, safeLogMsg);
  }

  if (code) {
    return res.status(code).json({
      error: redactSecrets(err.message || 'AI API error'),
      type:  err.code || err.error?.type || 'api_error',
    });
  }

  res.status(500).json({
    error: 'Internal server error',
    type: 'internal_error',
  });
}

module.exports = { errorHandler };
