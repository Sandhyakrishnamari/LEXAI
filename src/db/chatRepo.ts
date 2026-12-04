import { and, desc, eq, sql } from 'drizzle-orm';
import { db } from './index.ts';
import {
  applicationSettings,
  chatMessages,
  conversations,
  userFeedback,
} from './schema.ts';

export async function listUserConversations(
  userId: number,
  { limit = 20, offset = 0 }: { limit?: number; offset?: number } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 20, 1), 100);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  try {
    return await db
      .select()
      .from(conversations)
      .where(eq(conversations.userId, userId))
      .orderBy(desc(conversations.updatedAt))
      .limit(safeLimit)
      .offset(safeOffset);
  } catch (error) {
    console.error('Database query failed in listUserConversations:', error);
    throw new Error('Failed to load conversations.', { cause: error });
  }
}

export async function createConversation(
  userId: number,
  data: {
    title: string;
    state?: string;
    practiceArea?: string;
    language?: string;
    mode?: string;
  }
) {
  try {
    const [conv] = await db
      .insert(conversations)
      .values({
        userId,
        title: data.title.slice(0, 180),
        state: data.state || 'Tamil Nadu',
        practiceArea: data.practiceArea || 'Contract Law',
        language: data.language || 'en',
        mode: data.mode || 'explain',
      })
      .returning();
    return conv;
  } catch (error) {
    console.error('Database query failed in createConversation:', error);
    throw new Error('Failed to create conversation.', { cause: error });
  }
}

export async function getConversationForUser(userId: number, conversationId: number) {
  try {
    const rows = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database query failed in getConversationForUser:', error);
    throw new Error('Failed to verify conversation access.', { cause: error });
  }
}

export async function getConversationMessages(
  userId: number,
  conversationId: number,
  { limit = 50, offset = 0 }: { limit?: number; offset?: number } = {}
) {
  const safeLimit = Math.min(Math.max(Number(limit) || 50, 1), 200);
  const safeOffset = Math.max(Number(offset) || 0, 0);
  try {
    const conv = await getConversationForUser(userId, conversationId);
    if (!conv) return null;

    const messages = await db
      .select()
      .from(chatMessages)
      .where(
        and(
          eq(chatMessages.conversationId, conversationId),
          eq(chatMessages.userId, userId)
        )
      )
      .orderBy(chatMessages.createdAt, chatMessages.id)
      .limit(safeLimit)
      .offset(safeOffset);

    return { conversation: conv, messages };
  } catch (error) {
    console.error('Database query failed in getConversationMessages:', error);
    throw new Error('Failed to load conversation messages.', { cause: error });
  }
}

export async function appendConversationTurn(
  userId: number,
  conversationId: number | null,
  params: {
    userContent: string;
    assistantContent: string;
    state?: string;
    practiceArea?: string;
    mode?: string;
    language?: string;
    citations?: Array<Record<string, unknown>>;
    modelUsed?: string;
  }
) {
  try {
    let targetConvId = conversationId;
    if (targetConvId) {
      const owned = await getConversationForUser(userId, targetConvId);
      if (!owned) {
        targetConvId = null;
      }
    }
    if (!targetConvId) {
      const created = await createConversation(userId, {
        title: params.userContent.trim().slice(0, 100) || 'Legal Consultation',
        state: params.state,
        practiceArea: params.practiceArea,
        language: params.language,
        mode: params.mode,
      });
      targetConvId = created.id;
    }

    const [userMsg] = await db
      .insert(chatMessages)
      .values({
        conversationId: targetConvId,
        userId,
        role: 'user',
        content: params.userContent,
        mode: params.mode || 'explain',
        language: params.language || 'en',
        citations: [],
      })
      .returning();

    const [assistantMsg] = await db
      .insert(chatMessages)
      .values({
        conversationId: targetConvId,
        userId,
        role: 'assistant',
        content: params.assistantContent,
        mode: params.mode || 'explain',
        language: params.language || 'en',
        citations: params.citations || [],
        modelUsed: params.modelUsed || null,
      })
      .returning();

    await db
      .update(conversations)
      .set({
        updatedAt: sql`NOW()`,
        ...(params.state ? { state: params.state } : {}),
        ...(params.practiceArea ? { practiceArea: params.practiceArea } : {}),
        ...(params.mode ? { mode: params.mode } : {}),
        ...(params.language ? { language: params.language } : {}),
      })
      .where(and(eq(conversations.id, targetConvId), eq(conversations.userId, userId)));

    return {
      conversationId: targetConvId,
      userMessageId: userMsg.id,
      assistantMessageId: assistantMsg.id,
    };
  } catch (error) {
    console.error('Database query failed in appendConversationTurn:', error);
    throw new Error('Failed to save chat history.', { cause: error });
  }
}

export async function deleteConversation(userId: number, conversationId: number) {
  try {
    const deleted = await db
      .delete(conversations)
      .where(and(eq(conversations.id, conversationId), eq(conversations.userId, userId)))
      .returning({ id: conversations.id });
    return deleted.length > 0;
  } catch (error) {
    console.error('Database query failed in deleteConversation:', error);
    throw new Error('Failed to delete conversation.', { cause: error });
  }
}

export async function submitFeedback(
  userId: number,
  data: { messageId?: number | null; rating: number; comment?: string | null }
) {
  try {
    let validMsgId: number | null = null;
    if (data.messageId) {
      const rows = await db
        .select({ id: chatMessages.id })
        .from(chatMessages)
        .where(and(eq(chatMessages.id, data.messageId), eq(chatMessages.userId, userId)))
        .limit(1);
      if (!rows.length) {
        return { notFound: true as const };
      }
      validMsgId = rows[0].id;
    }

    const [fb] = await db
      .insert(userFeedback)
      .values({
        userId,
        messageId: validMsgId,
        rating: data.rating,
        comment: data.comment ? data.comment.slice(0, 1000) : null,
      })
      .returning();

    return { feedback: fb };
  } catch (error) {
    console.error('Database query failed in submitFeedback:', error);
    throw new Error('Failed to record feedback.', { cause: error });
  }
}

export async function getUserSettings(userId: number) {
  try {
    const rows = await db
      .select()
      .from(applicationSettings)
      .where(eq(applicationSettings.userId, userId))
      .limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database query failed in getUserSettings:', error);
    throw new Error('Failed to load settings.', { cause: error });
  }
}

export async function updateUserSettings(
  userId: number,
  updates: {
    defaultState?: string;
    defaultLanguage?: string;
    defaultArea?: string;
    defaultMode?: string;
    topK?: number;
  }
) {
  try {
    const [row] = await db
      .insert(applicationSettings)
      .values({
        userId,
        defaultState: updates.defaultState || 'Tamil Nadu',
        defaultLanguage: updates.defaultLanguage || 'en',
        defaultArea: updates.defaultArea || 'Contract Law',
        defaultMode: updates.defaultMode || 'explain',
        topK: updates.topK ?? 5,
      })
      .onConflictDoUpdate({
        target: applicationSettings.userId,
        set: {
          ...(updates.defaultState ? { defaultState: updates.defaultState } : {}),
          ...(updates.defaultLanguage ? { defaultLanguage: updates.defaultLanguage } : {}),
          ...(updates.defaultArea ? { defaultArea: updates.defaultArea } : {}),
          ...(updates.defaultMode ? { defaultMode: updates.defaultMode } : {}),
          ...(updates.topK !== undefined ? { topK: updates.topK } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();
    return row;
  } catch (error) {
    console.error('Database query failed in updateUserSettings:', error);
    throw new Error('Failed to update settings.', { cause: error });
  }
}
