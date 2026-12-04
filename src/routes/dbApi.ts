import express from 'express';
import firebaseConfig from '../../firebase-applet-config.json' with { type: 'json' };
import { requireAuth } from '../middleware/auth.ts';
import type { AuthRequest } from '../middleware/auth.ts';
import {
  deleteConversation,
  getConversationMessages,
  getUserSettings,
  listUserConversations,
  submitFeedback,
  updateUserSettings,
} from '../db/chatRepo.ts';
import { updateUserPreferences } from '../db/users.ts';
import {
  deleteUserDocument,
  ingestLegalDocument,
  listLegalDocuments,
  searchSimilarChunks,
} from '../db/ragRepo.ts';
import { generateEmbedding } from '../services/ragService.ts';

const router = express.Router();

// Public non-secret Firebase web app config for browser SDK initialization
router.get('/auth/config', (_req, res) => {
  res.json({
    apiKey: firebaseConfig.apiKey,
    authDomain: firebaseConfig.authDomain,
    projectId: firebaseConfig.projectId,
    appId: firebaseConfig.appId,
  });
});

// ── Authenticated User Profile & Settings ──────────────────────
router.get('/me', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const settings = await getUserSettings(authReq.dbUser!.id);
    res.json({
      user: authReq.dbUser,
      settings,
    });
  } catch (err) {
    next(err);
  }
});

router.patch('/me', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const body = (req.body || {}) as Record<string, unknown>;
    const preferredState = typeof body.preferredState === 'string' ? body.preferredState.trim() : undefined;
    const preferredLanguage = body.preferredLanguage === 'ta' || body.preferredLanguage === 'en' ? body.preferredLanguage : undefined;
    const displayName = typeof body.displayName === 'string' ? body.displayName.trim().slice(0, 120) : undefined;
    const topK = typeof body.topK === 'number' && body.topK >= 1 && body.topK <= 15 ? Math.floor(body.topK) : undefined;

    const updatedUser = await updateUserPreferences(authReq.dbUser!.id, {
      displayName,
      preferredState,
      preferredLanguage,
    });
    const updatedSettings = await updateUserSettings(authReq.dbUser!.id, {
      defaultState: preferredState,
      defaultLanguage: preferredLanguage,
      defaultArea: typeof body.defaultArea === 'string' ? body.defaultArea.trim() : undefined,
      defaultMode: typeof body.defaultMode === 'string' ? body.defaultMode.trim() : undefined,
      topK,
    });
    res.json({ user: updatedUser, settings: updatedSettings });
  } catch (err) {
    next(err);
  }
});

// ── Conversations & Message History (User Isolated) ────────────
router.get('/conversations', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const limit = parseInt(String(req.query.limit || '20'), 10);
    const offset = parseInt(String(req.query.offset || '0'), 10);
    const items = await listUserConversations(authReq.dbUser!.id, { limit, offset });
    res.json({ conversations: items });
  } catch (err) {
    next(err);
  }
});

router.get('/conversations/:id/messages', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const convId = parseInt(String(req.params.id), 10);
    if (!Number.isInteger(convId) || convId <= 0) {
      return res.status(400).json({ error: 'Invalid conversation ID.' });
    }
    const limit = parseInt(String(req.query.limit || '50'), 10);
    const offset = parseInt(String(req.query.offset || '0'), 10);
    const data = await getConversationMessages(authReq.dbUser!.id, convId, { limit, offset });
    if (!data) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }
    res.json(data);
  } catch (err) {
    next(err);
  }
});

router.delete('/conversations/:id', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const convId = parseInt(String(req.params.id), 10);
    if (!Number.isInteger(convId) || convId <= 0) {
      return res.status(400).json({ error: 'Invalid conversation ID.' });
    }
    const deleted = await deleteConversation(authReq.dbUser!.id, convId);
    if (!deleted) {
      return res.status(404).json({ error: 'Conversation not found.' });
    }
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// ── Legal Knowledge Base & Semantic Vector Search ──────────────
router.get('/documents', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const state = typeof req.query.state === 'string' ? req.query.state : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category : undefined;
    const limit = parseInt(String(req.query.limit || '20'), 10);
    const offset = parseInt(String(req.query.offset || '0'), 10);
    const docs = await listLegalDocuments({
      userId: authReq.dbUser!.id,
      state,
      category,
      limit,
      offset,
    });
    res.json({ documents: docs });
  } catch (err) {
    next(err);
  }
});

router.post('/documents', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const body = (req.body || {}) as Record<string, unknown>;
    const title = typeof body.title === 'string' ? body.title.trim() : '';
    const category = typeof body.category === 'string' ? body.category.trim() : 'Contract Law';
    const jurisdictionState = typeof body.jurisdictionState === 'string' ? body.jurisdictionState.trim() : 'All India';
    const language = body.language === 'ta' ? 'ta' : 'en';
    const rawText = typeof body.content === 'string' ? body.content.trim() : '';
    const actCitation = typeof body.actCitation === 'string' ? body.actCitation.trim() : undefined;
    const sourceName = typeof body.sourceName === 'string' ? body.sourceName.trim() : title;

    if (!title || title.length < 3) {
      return res.status(400).json({ error: 'Document title must be at least 3 characters.' });
    }
    if (!rawText || rawText.length < 20) {
      return res.status(400).json({ error: 'Document content must be at least 20 characters.' });
    }
    if (rawText.length > 100000) {
      return res.status(400).json({ error: 'Document content exceeds 100,000 characters.' });
    }

    const result = await ingestLegalDocument({
      uploadedByUserId: authReq.dbUser!.id,
      title,
      category,
      jurisdictionState,
      language,
      rawText,
      actCitation,
      sourceName,
      isPublic: false,
      embedFn: generateEmbedding,
    });

    res.status(result.deduplicated ? 200 : 201).json(result);
  } catch (err) {
    next(err);
  }
});

router.post('/documents/search', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const body = (req.body || {}) as Record<string, unknown>;
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query) {
      return res.status(400).json({ error: 'Search query is required.' });
    }
    const state = typeof body.state === 'string' ? body.state : undefined;
    const category = typeof body.category === 'string' ? body.category : undefined;
    const topK = typeof body.topK === 'number' ? body.topK : 5;

    const { vector } = await generateEmbedding(query);
    const results = await searchSimilarChunks({
      queryEmbedding: vector,
      state,
      category,
      topK,
      userId: authReq.dbUser!.id,
    });
    res.json({ results });
  } catch (err) {
    next(err);
  }
});

router.delete('/documents/:id', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const docId = parseInt(String(req.params.id), 10);
    if (!Number.isInteger(docId) || docId <= 0) {
      return res.status(400).json({ error: 'Invalid document ID.' });
    }
    const deleted = await deleteUserDocument(authReq.dbUser!.id, docId);
    if (!deleted) {
      return res.status(404).json({ error: 'Document not found or not owned by you.' });
    }
    res.json({ deleted: true });
  } catch (err) {
    next(err);
  }
});

// ── User Feedback ──────────────────────────────────────────────
router.post('/feedback', requireAuth, async (req, res, next) => {
  try {
    const authReq = req as unknown as AuthRequest;
    const body = (req.body || {}) as Record<string, unknown>;
    const rating = Number(body.rating);
    const messageId = body.messageId !== undefined && body.messageId !== null ? Number(body.messageId) : null;
    const comment = typeof body.comment === 'string' ? body.comment.trim() : null;

    if (!Number.isInteger(rating) || rating < -1 || rating > 5) {
      return res.status(400).json({ error: 'Rating must be an integer between -1 and 5.' });
    }
    if (messageId !== null && (!Number.isInteger(messageId) || messageId <= 0)) {
      return res.status(400).json({ error: 'Invalid messageId.' });
    }

    const resData = await submitFeedback(authReq.dbUser!.id, { messageId, rating, comment });
    if ('notFound' in resData) {
      return res.status(404).json({ error: 'Message not found.' });
    }
    res.status(201).json(resData);
  } catch (err) {
    next(err);
  }
});

export default router;
