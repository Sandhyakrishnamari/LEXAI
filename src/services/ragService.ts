import { GoogleGenAI } from '@google/genai';
import { searchSimilarChunks } from '../db/ragRepo.ts';

const EMBEDDING_MODEL = 'gemini-embedding-2';
const EMBEDDING_DIM = 768;
const MAX_CACHE_ENTRIES = 100;
const embeddingCache = new Map<string, { vector: number[]; model: string }>();

export function detectLanguage(text: string, preferred?: string): 'en' | 'ta' {
  if (/[\u0B80-\u0BFF]/.test(text)) {
    return 'ta';
  }
  return preferred === 'ta' ? 'ta' : 'en';
}

export async function generateEmbedding(text: string): Promise<{ vector: number[]; model: string }> {
  const normalized = text.trim();
  if (!normalized) {
    throw new Error('Cannot generate embedding for empty text.');
  }

  const cacheKey = normalized.slice(0, 1000);
  const cached = embeddingCache.get(cacheKey);
  if (cached) {
    return cached;
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey || apiKey.includes('your-key-here')) {
    const err = new Error('GEMINI_API_KEY is required for embeddings.') as Error & { statusCode?: number };
    err.statusCode = 503;
    throw err;
  }

  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: { 'User-Agent': 'aistudio-build' },
    },
  });

  const response = await ai.models.embedContent({
    model: EMBEDDING_MODEL,
    contents: normalized.slice(0, 8000),
    config: {
      outputDimensionality: EMBEDDING_DIM,
    },
  });

  const values = response.embeddings?.[0]?.values;
  if (!Array.isArray(values) || values.length !== EMBEDDING_DIM) {
    throw new Error('Embedding provider returned invalid vector dimensions.');
  }

  const result = { vector: values, model: EMBEDDING_MODEL };
  if (embeddingCache.size >= MAX_CACHE_ENTRIES) {
    const firstKey = embeddingCache.keys().next().value;
    if (firstKey !== undefined) embeddingCache.delete(firstKey);
  }
  embeddingCache.set(cacheKey, result);
  return result;
}

export async function retrieveRagContext(params: {
  query: string;
  state?: string;
  area?: string;
  topK?: number;
  userId?: number | null;
}) {
  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY;
  if (!apiKey || apiKey.includes('your-key-here')) {
    return { chunks: [], promptContext: '' };
  }

  try {
    const { vector } = await generateEmbedding(params.query);
    let matches = await searchSimilarChunks({
      queryEmbedding: vector,
      state: params.state,
      category: params.area,
      topK: params.topK ?? 5,
      userId: params.userId ?? null,
    });

    // If category filter was too narrow, broaden across all categories for the state
    if (matches.length === 0 && params.area) {
      matches = await searchSimilarChunks({
        queryEmbedding: vector,
        state: params.state,
        topK: params.topK ?? 5,
        userId: params.userId ?? null,
      });
    }

    const relevant = matches.filter((m) => Number(m.similarity) >= 0.35);
    if (relevant.length === 0) {
      return {
        chunks: [],
        promptContext:
          'RETRIEVED KNOWLEDGE BASE STATUS: No matching custom knowledge-base documents were found for this query. Ground your response strictly in verified Indian statutory law and do not invent citations or unsupported claims.',
      };
    }

    const formatted = relevant
      .map(
        (m, idx) =>
          `[Source ${idx + 1}: ${m.title}${m.actCitation ? ` (${m.actCitation})` : ''}${m.sectionRef ? ` — ${m.sectionRef}` : ''}, Jurisdiction: ${m.jurisdictionState}, Similarity: ${Number(m.similarity).toFixed(2)}]\n${m.content}`
      )
      .join('\n\n');

    return {
      chunks: relevant.map((m) => ({
        chunkId: m.chunkId,
        documentId: m.documentId,
        title: m.title,
        actCitation: m.actCitation,
        sectionRef: m.sectionRef,
        jurisdictionState: m.jurisdictionState,
        similarity: Number(Number(m.similarity).toFixed(3)),
      })),
      promptContext: `RETRIEVED VERIFIED LEGAL CONTEXT (cite relevant sources accurately):\n${formatted}`,
    };
  } catch (error) {
    console.warn('RAG retrieval skipped:', (error as Error).message);
    return { chunks: [], promptContext: '' };
  }
}
