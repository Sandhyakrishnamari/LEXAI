import crypto from 'crypto';
import { and, cosineDistance, desc, eq, inArray, or, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  documentChunks,
  documentEmbeddings,
  legalDocuments,
  legalSources,
} from './schema.ts';

export function sha256(text: string): string {
  return crypto.createHash('sha256').update(text.trim()).digest('hex');
}

export function chunkLegalText(
  rawText: string,
  { maxChars = 900, overlapChars = 140 }: { maxChars?: number; overlapChars?: number } = {}
): Array<{ index: number; content: string; sectionRef: string | null; chunkHash: string; tokenCount: number }> {
  const cleaned = rawText.replace(/\r\n/g, '\n').trim();
  if (!cleaned) return [];

  const paragraphs = cleaned.split(/\n{2,}/);
  const chunks: Array<{ index: number; content: string; sectionRef: string | null; chunkHash: string; tokenCount: number }> = [];
  let buffer = '';

  const pushChunk = (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const secMatch = trimmed.match(/\b((?:Section|Sec\.?|Article|Art\.?|Rule)\s+\d+[A-Za-z0-9()\-]*)/i);
    chunks.push({
      index: chunks.length,
      content: trimmed,
      sectionRef: secMatch ? secMatch[1] : null,
      chunkHash: sha256(trimmed),
      tokenCount: Math.ceil(trimmed.split(/\s+/).length * 1.3),
    });
  };

  for (const para of paragraphs) {
    const p = para.trim();
    if (!p) continue;
    if ((buffer + '\n\n' + p).length <= maxChars) {
      buffer = buffer ? `${buffer}\n\n${p}` : p;
    } else {
      if (buffer) {
        pushChunk(buffer);
        const tail = buffer.slice(Math.max(0, buffer.length - overlapChars));
        buffer = tail ? `${tail}\n${p}` : p;
      } else {
        // Split very long single paragraph cleanly
        for (let i = 0; i < p.length; i += maxChars - overlapChars) {
          pushChunk(p.slice(i, i + maxChars));
        }
        buffer = '';
      }
    }
  }
  if (buffer) pushChunk(buffer);

  return chunks;
}

export async function upsertLegalSource(data: {
  name: string;
  actCitation: string;
  category: string;
  jurisdictionState?: string;
  sourceUrl?: string | null;
  description?: string | null;
}) {
  try {
    const [row] = await db
      .insert(legalSources)
      .values({
        name: data.name,
        actCitation: data.actCitation,
        category: data.category,
        jurisdictionState: data.jurisdictionState || 'All India',
        sourceUrl: data.sourceUrl ?? null,
        description: data.description ?? null,
      })
      .onConflictDoUpdate({
        target: legalSources.actCitation,
        set: {
          name: data.name,
          category: data.category,
          jurisdictionState: data.jurisdictionState || 'All India',
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  } catch (error) {
    console.error('Database query failed in upsertLegalSource:', error);
    throw new Error('Failed to save legal source.', { cause: error });
  }
}

export async function ingestLegalDocument(params: {
  uploadedByUserId?: number | null;
  sourceName?: string;
  actCitation?: string;
  title: string;
  category: string;
  jurisdictionState?: string;
  language?: string;
  rawText: string;
  storageUri?: string | null;
  mimeType?: string;
  isPublic?: boolean;
  metadata?: Record<string, unknown>;
  embedFn: (text: string) => Promise<{ vector: number[]; model: string }>;
}) {
  const contentHash = sha256(params.rawText);

  try {
    const existing = await db
      .select()
      .from(legalDocuments)
      .where(eq(legalDocuments.contentHash, contentHash))
      .limit(1);

    if (existing.length > 0) {
      return { document: existing[0], deduplicated: true, chunksCreated: 0 };
    }

    let legalSourceId: number | null = null;
    if (params.actCitation && params.sourceName) {
      const src = await upsertLegalSource({
        name: params.sourceName,
        actCitation: params.actCitation,
        category: params.category,
        jurisdictionState: params.jurisdictionState || 'All India',
      });
      legalSourceId = src.id;
    }

    const [doc] = await db
      .insert(legalDocuments)
      .values({
        uploadedByUserId: params.uploadedByUserId ?? null,
        legalSourceId,
        title: params.title.trim().slice(0, 220),
        category: params.category,
        jurisdictionState: params.jurisdictionState || 'All India',
        language: params.language || 'en',
        contentHash,
        storageUri: params.storageUri ?? null,
        mimeType: params.mimeType || 'text/plain',
        isPublic: params.isPublic ?? false,
        metadata: params.metadata || {},
      })
      .returning();

    const chunks = chunkLegalText(params.rawText);
    let chunksCreated = 0;

    for (const ch of chunks) {
      const inserted = await db
        .insert(documentChunks)
        .values({
          documentId: doc.id,
          chunkIndex: ch.index,
          chunkHash: ch.chunkHash,
          sectionRef: ch.sectionRef,
          content: ch.content,
          tokenCount: ch.tokenCount,
        })
        .onConflictDoNothing()
        .returning();

      if (inserted.length > 0) {
        const chunkRow = inserted[0];
        const emb = await params.embedFn(ch.content);
        await db
          .insert(documentEmbeddings)
          .values({
            chunkId: chunkRow.id,
            documentId: doc.id,
            embeddingModel: emb.model,
            embedding: emb.vector,
          })
          .onConflictDoNothing({ target: documentEmbeddings.chunkId });
        chunksCreated++;
      }
    }

    return { document: doc, deduplicated: false, chunksCreated };
  } catch (error) {
    console.error('Database query failed in ingestLegalDocument:', error);
    throw new Error('Failed to ingest legal document.', { cause: error });
  }
}

export async function searchSimilarChunks(params: {
  queryEmbedding: number[];
  state?: string;
  category?: string;
  topK?: number;
  userId?: number | null;
}) {
  const safeTopK = Math.min(Math.max(Number(params.topK) || 5, 1), 15);
  try {
    const similarity = sql<number>`1 - (${cosineDistance(
      documentEmbeddings.embedding,
      params.queryEmbedding
    )})`;

    const conditions = [];
    if (params.userId) {
      conditions.push(
        or(eq(legalDocuments.isPublic, true), eq(legalDocuments.uploadedByUserId, params.userId))
      );
    } else {
      conditions.push(eq(legalDocuments.isPublic, true));
    }

    if (params.state && params.state !== 'All India') {
      conditions.push(
        inArray(legalDocuments.jurisdictionState, [params.state, 'All India'])
      );
    }

    if (params.category && params.category !== 'General Indian Law') {
      conditions.push(eq(legalDocuments.category, params.category));
    }

    const rows = await db
      .select({
        chunkId: documentChunks.id,
        documentId: legalDocuments.id,
        title: legalDocuments.title,
        category: legalDocuments.category,
        jurisdictionState: legalDocuments.jurisdictionState,
        sectionRef: documentChunks.sectionRef,
        content: documentChunks.content,
        actCitation: legalSources.actCitation,
        sourceName: legalSources.name,
        similarity,
      })
      .from(documentEmbeddings)
      .innerJoin(documentChunks, eq(documentEmbeddings.chunkId, documentChunks.id))
      .innerJoin(legalDocuments, eq(documentChunks.documentId, legalDocuments.id))
      .leftJoin(legalSources, eq(legalDocuments.legalSourceId, legalSources.id))
      .where(and(...conditions))
      .orderBy(desc(similarity))
      .limit(safeTopK);

    return rows;
  } catch (error) {
    console.error('Database query failed in searchSimilarChunks:', error);
    throw new Error('Semantic legal search failed.', { cause: error });
  }
}

export async function listLegalDocuments({
  userId,
  state,
  category,
  limit = 20,
  offset = 0,
}: {
  userId?: number | null;
  state?: string;
  category?: string;
  limit?: number;
  offset?: number;
}) {
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  try {
    const conditions = [];
    if (userId) {
      conditions.push(
        or(eq(legalDocuments.isPublic, true), eq(legalDocuments.uploadedByUserId, userId))
      );
    } else {
      conditions.push(eq(legalDocuments.isPublic, true));
    }
    if (state && state !== 'All India') {
      conditions.push(
        inArray(legalDocuments.jurisdictionState, [state, 'All India'])
      );
    }
    if (category) {
      conditions.push(eq(legalDocuments.category, category));
    }

    return await db
      .select({
        id: legalDocuments.id,
        title: legalDocuments.title,
        category: legalDocuments.category,
        jurisdictionState: legalDocuments.jurisdictionState,
        language: legalDocuments.language,
        isPublic: legalDocuments.isPublic,
        uploadedByUserId: legalDocuments.uploadedByUserId,
        createdAt: legalDocuments.createdAt,
      })
      .from(legalDocuments)
      .where(and(...conditions))
      .orderBy(desc(legalDocuments.createdAt))
      .limit(safeLimit)
      .offset(safeOffset);
  } catch (error) {
    console.error('Database query failed in listLegalDocuments:', error);
    throw new Error('Failed to list legal documents.', { cause: error });
  }
}

export async function deleteUserDocument(userId: number, documentId: number) {
  try {
    const deleted = await db
      .delete(legalDocuments)
      .where(
        and(
          eq(legalDocuments.id, documentId),
          eq(legalDocuments.uploadedByUserId, userId)
        )
      )
      .returning({ id: legalDocuments.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Database query failed in deleteUserDocument:', error);
    throw new Error('Failed to delete legal document.', { cause: error });
  }
}
