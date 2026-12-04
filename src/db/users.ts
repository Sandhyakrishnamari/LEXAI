import { eq } from 'drizzle-orm';
import { db } from './index.ts';
import { applicationSettings, users } from './schema.ts';

export async function getOrCreateUser(
  uid: string,
  email: string,
  displayName?: string | null
) {
  try {
    const result = await db
      .insert(users)
      .values({
        uid,
        email,
        displayName: displayName ?? null,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          ...(displayName ? { displayName } : {}),
          updatedAt: new Date(),
        },
      })
      .returning();

    const user = result[0];
    await db
      .insert(applicationSettings)
      .values({ userId: user.id })
      .onConflictDoNothing({ target: applicationSettings.userId });

    return user;
  } catch (error) {
    console.error('Database query failed in getOrCreateUser:', error);
    throw new Error('Failed to synchronize user profile.', { cause: error });
  }
}

export async function getUserByUid(uid: string) {
  try {
    const rows = await db.select().from(users).where(eq(users.uid, uid)).limit(1);
    return rows[0] ?? null;
  } catch (error) {
    console.error('Database query failed in getUserByUid:', error);
    throw new Error('Database query failed. Please try again later.', { cause: error });
  }
}

export async function updateUserPreferences(
  userId: number,
  prefs: {
    displayName?: string;
    preferredState?: string;
    preferredLanguage?: string;
  }
) {
  try {
    const [updated] = await db
      .update(users)
      .set({
        ...(prefs.displayName !== undefined ? { displayName: prefs.displayName } : {}),
        ...(prefs.preferredState !== undefined ? { preferredState: prefs.preferredState } : {}),
        ...(prefs.preferredLanguage !== undefined ? { preferredLanguage: prefs.preferredLanguage } : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.id, userId))
      .returning();
    return updated ?? null;
  } catch (error) {
    console.error('Database query failed in updateUserPreferences:', error);
    throw new Error('Failed to update user preferences.', { cause: error });
  }
}
