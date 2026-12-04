import { relations } from 'drizzle-orm';
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  serial,
  text,
  timestamp,
  uniqueIndex,
  vector,
} from 'drizzle-orm/pg-core';

// 1. users
export const users = pgTable('users', {
  id: serial('id').primaryKey(),
  uid: text('uid').notNull().unique(),
  email: text('email').notNull(),
  displayName: text('display_name'),
  role: text('role').notNull().default('user'),
  preferredState: text('preferred_state').notNull().default('Tamil Nadu'),
  preferredLanguage: text('preferred_language').notNull().default('en'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// 2. conversations
export const conversations = pgTable(
  'conversations',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    title: text('title').notNull(),
    state: text('state').notNull().default('Tamil Nadu'),
    practiceArea: text('practice_area').notNull().default('Contract Law'),
    language: text('language').notNull().default('en'),
    mode: text('mode').notNull().default('explain'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_conversations_user_updated').on(table.userId, table.updatedAt),
  ]
);

// 3. chat_messages
export const chatMessages = pgTable(
  'chat_messages',
  {
    id: serial('id').primaryKey(),
    conversationId: integer('conversation_id')
      .references(() => conversations.id, { onDelete: 'cascade' })
      .notNull(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: text('role').notNull(),
    content: text('content').notNull(),
    mode: text('mode').notNull().default('explain'),
    language: text('language').notNull().default('en'),
    citations: jsonb('citations').$type<Array<Record<string, unknown>>>().default([]).notNull(),
    modelUsed: text('model_used'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_chat_messages_conv_created').on(table.conversationId, table.createdAt),
    index('idx_chat_messages_user').on(table.userId),
  ]
);

// 4. legal_sources
export const legalSources = pgTable(
  'legal_sources',
  {
    id: serial('id').primaryKey(),
    name: text('name').notNull(),
    actCitation: text('act_citation').notNull().unique(),
    category: text('category').notNull(),
    jurisdictionState: text('jurisdiction_state').notNull().default('All India'),
    sourceUrl: text('source_url'),
    description: text('description'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_legal_sources_cat_state').on(table.category, table.jurisdictionState),
  ]
);

// 5. legal_documents
export const legalDocuments = pgTable(
  'legal_documents',
  {
    id: serial('id').primaryKey(),
    uploadedByUserId: integer('uploaded_by_user_id').references(() => users.id, {
      onDelete: 'set null',
    }),
    legalSourceId: integer('legal_source_id').references(() => legalSources.id, {
      onDelete: 'set null',
    }),
    title: text('title').notNull(),
    category: text('category').notNull(),
    jurisdictionState: text('jurisdiction_state').notNull().default('All India'),
    language: text('language').notNull().default('en'),
    contentHash: text('content_hash').notNull().unique(),
    storageUri: text('storage_uri'),
    mimeType: text('mime_type').notNull().default('text/plain'),
    isPublic: boolean('is_public').notNull().default(true),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().default({}).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_legal_docs_cat_state').on(table.category, table.jurisdictionState),
    index('idx_legal_docs_user').on(table.uploadedByUserId),
  ]
);

// 6. document_chunks
export const documentChunks = pgTable(
  'document_chunks',
  {
    id: serial('id').primaryKey(),
    documentId: integer('document_id')
      .references(() => legalDocuments.id, { onDelete: 'cascade' })
      .notNull(),
    chunkIndex: integer('chunk_index').notNull(),
    chunkHash: text('chunk_hash').notNull(),
    sectionRef: text('section_ref'),
    content: text('content').notNull(),
    tokenCount: integer('token_count').notNull().default(0),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('uq_doc_chunks_doc_hash').on(table.documentId, table.chunkHash),
    uniqueIndex('uq_doc_chunks_doc_idx').on(table.documentId, table.chunkIndex),
  ]
);

// 7. document_embeddings (pgvector 768-dim)
export const documentEmbeddings = pgTable(
  'document_embeddings',
  {
    id: serial('id').primaryKey(),
    chunkId: integer('chunk_id')
      .references(() => documentChunks.id, { onDelete: 'cascade' })
      .notNull()
      .unique(),
    documentId: integer('document_id')
      .references(() => legalDocuments.id, { onDelete: 'cascade' })
      .notNull(),
    embeddingModel: text('embedding_model').notNull().default('gemini-embedding-2'),
    embedding: vector('embedding', { dimensions: 768 }).notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_doc_embeddings_hnsw').using('hnsw', table.embedding.op('vector_cosine_ops')),
    index('idx_doc_embeddings_doc').on(table.documentId),
  ]
);

// 8. user_feedback
export const userFeedback = pgTable(
  'user_feedback',
  {
    id: serial('id').primaryKey(),
    userId: integer('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    messageId: integer('message_id').references(() => chatMessages.id, {
      onDelete: 'cascade',
    }),
    rating: integer('rating').notNull(),
    comment: text('comment'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => [
    index('idx_feedback_user_msg').on(table.userId, table.messageId),
  ]
);

// 9. application_settings
export const applicationSettings = pgTable('application_settings', {
  id: serial('id').primaryKey(),
  userId: integer('user_id')
    .references(() => users.id, { onDelete: 'cascade' })
    .notNull()
    .unique(),
  defaultState: text('default_state').notNull().default('Tamil Nadu'),
  defaultLanguage: text('default_language').notNull().default('en'),
  defaultArea: text('default_area').notNull().default('Contract Law'),
  defaultMode: text('default_mode').notNull().default('explain'),
  topK: integer('top_k').notNull().default(5),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

// ── Relations ──────────────────────────────────────────────────
export const usersRelations = relations(users, ({ many, one }) => ({
  conversations: many(conversations),
  messages: many(chatMessages),
  documents: many(legalDocuments),
  feedback: many(userFeedback),
  settings: one(applicationSettings, {
    fields: [users.id],
    references: [applicationSettings.userId],
  }),
}));

export const conversationsRelations = relations(conversations, ({ one, many }) => ({
  user: one(users, {
    fields: [conversations.userId],
    references: [users.id],
  }),
  messages: many(chatMessages),
}));

export const chatMessagesRelations = relations(chatMessages, ({ one, many }) => ({
  conversation: one(conversations, {
    fields: [chatMessages.conversationId],
    references: [conversations.id],
  }),
  user: one(users, {
    fields: [chatMessages.userId],
    references: [users.id],
  }),
  feedback: many(userFeedback),
}));

export const legalSourcesRelations = relations(legalSources, ({ many }) => ({
  documents: many(legalDocuments),
}));

export const legalDocumentsRelations = relations(legalDocuments, ({ one, many }) => ({
  uploadedBy: one(users, {
    fields: [legalDocuments.uploadedByUserId],
    references: [users.id],
  }),
  legalSource: one(legalSources, {
    fields: [legalDocuments.legalSourceId],
    references: [legalSources.id],
  }),
  chunks: many(documentChunks),
  embeddings: many(documentEmbeddings),
}));

export const documentChunksRelations = relations(documentChunks, ({ one }) => ({
  document: one(legalDocuments, {
    fields: [documentChunks.documentId],
    references: [legalDocuments.id],
  }),
  embedding: one(documentEmbeddings, {
    fields: [documentChunks.id],
    references: [documentEmbeddings.chunkId],
  }),
}));

export const documentEmbeddingsRelations = relations(documentEmbeddings, ({ one }) => ({
  chunk: one(documentChunks, {
    fields: [documentEmbeddings.chunkId],
    references: [documentChunks.id],
  }),
  document: one(legalDocuments, {
    fields: [documentEmbeddings.documentId],
    references: [legalDocuments.id],
  }),
}));

export const userFeedbackRelations = relations(userFeedback, ({ one }) => ({
  user: one(users, {
    fields: [userFeedback.userId],
    references: [users.id],
  }),
  message: one(chatMessages, {
    fields: [userFeedback.messageId],
    references: [chatMessages.id],
  }),
}));

export const applicationSettingsRelations = relations(applicationSettings, ({ one }) => ({
  user: one(users, {
    fields: [applicationSettings.userId],
    references: [users.id],
  }),
}));
