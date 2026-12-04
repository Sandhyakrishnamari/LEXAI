// ═══════════════════════════════════════════════════════════════
//  LexAI India — Backend Server
//  Express + Gemini / Anthropic + Cloud SQL PostgreSQL (pgvector)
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
const quizRoute       = require('./routes/quiz');
const healthRoute     = require('./routes/health');
const dbApiRoute      = require('./src/routes/dbApi.ts').default;
const { errorHandler }    = require('./middleware/errorHandler');
const { getActiveProvider } = require('./config/ai');

// ── Validate env ──────────────────────────────────────────────
const activeProvider = getActiveProvider();
if (!activeProvider.provider) {
  console.warn('⚠️  No AI API key set (GEMINI_API_KEY or ANTHROPIC_API_KEY) — AI endpoints will return 503 until configured.');
}

const app = express();
app.set('trust proxy', 1);

// ── Security headers ──────────────────────────────────────────
app.use(helmet({
  contentSecurityPolicy: false,
  crossOriginEmbedderPolicy: false,
  crossOriginOpenerPolicy: false,
  xFrameOptions: false,
}));

// ── CORS ──────────────────────────────────────────────────────
app.use(cors({
  origin:         true,
  methods:        ['GET', 'POST', 'PATCH', 'DELETE'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  credentials:    true,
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
app.use('/api/quiz',     quizRoute);
app.use('/api',          dbApiRoute);

// ── Firebase Browser SDK (allowlisted 2 files) ───────────────
app.get('/vendor/firebase/firebase-app-compat.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'node_modules/firebase/firebase-app-compat.js'));
});
app.get('/vendor/firebase/firebase-auth-compat.js', (req, res) => {
  res.sendFile(path.join(__dirname, 'node_modules/firebase/firebase-auth-compat.js'));
});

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
  ║  🤖  Model : ${activeProvider.model || config.geminiModel}    ║
  ║  🌍  Env   : ${config.nodeEnv.padEnd(12)}              ║
  ╚══════════════════════════════════════════╝
  `);
});

module.exports = app;
