// ═══════════════════════════════════════════════════════════════
//  LexAI India — Backend Server
//  Express + Anthropic SDK | Node.js 18+
// ═══════════════════════════════════════════════════════════════
const path       = require('path');
const express    = require('express');
const cors       = require('cors');
const helmet     = require('helmet');
const morgan     = require('morgan');
const rateLimit  = require('express-rate-limit');

const config          = require('./config');
const chatRoute       = require('./routes/chat');
const documentRoute   = require('./routes/document');
const healthRoute     = require('./routes/health');
const { errorHandler } = require('./middleware/errorHandler');

// ── Validate env ──────────────────────────────────────────────
if (!config.anthropicApiKey) {
  console.warn('⚠️  ANTHROPIC_API_KEY is not set in .env — AI endpoints will return 503 until configured.');
}

const app = express();

// ── Security headers ──────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  xFrameOptions: false,
}));

// ── CORS ──────────────────────────────────────────────────────
app.use(cors({
  origin:      true,
  methods:     ['GET', 'POST'],
  credentials: true,
}));

// ── Body parsing ──────────────────────────────────────────────
app.use(express.json({ limit: '10mb' }));

// ── Request logging ───────────────────────────────────────────
app.use(morgan(config.nodeEnv === 'production' ? 'combined' : 'dev'));

// ── Global rate limiter ───────────────────────────────────────
const limiter = rateLimit({
  windowMs: config.rateLimit.windowMs,
  max:      config.rateLimit.max,
  standardHeaders: true,
  legacyHeaders:   false,
  message: {
    error: `Too many requests. Max ${config.rateLimit.max} per minute. Please slow down.`,
  },
});
app.use('/api/', limiter);

// ── Routes ────────────────────────────────────────────────────
app.use('/api/health',   healthRoute);
app.use('/api/chat',     chatRoute);
app.use('/api/document', documentRoute);

// ── Static Frontend ───────────────────────────────────────────
app.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, 'LEGAL.html'));
});
app.get('/LEGAL.html', (req, res) => {
  res.sendFile(path.join(__dirname, 'LEGAL.html'));
});
app.use(express.static(path.join(__dirname, 'public')));

// ── 404 handler ───────────────────────────────────────────────
app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` });
});

// ── Error handler (must be last) ──────────────────────────────
app.use(errorHandler);

// ── Start ─────────────────────────────────────────────────────
const PORT = config.port || 3000;
app.listen(PORT, '0.0.0.0', () => {
  console.log(`
  ╔══════════════════════════════════════════╗
  ║        LexAI India — Backend             ║
  ║  ⚡  http://0.0.0.0:${PORT}                ║
  ║  🤖  Model : ${config.model}    ║
  ║  🌍  Env   : ${config.nodeEnv.padEnd(12)}              ║
  ╚══════════════════════════════════════════╝
  `);
});

module.exports = app;
