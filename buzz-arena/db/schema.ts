import { sqliteTable, text, integer, uniqueIndex } from 'drizzle-orm/sqlite-core';

export const rooms = sqliteTable('buzz_rooms', {
  code: text('code').primaryKey(),
  hostHash: text('host_hash').notNull(),
  state: text('state').notNull(),
  revision: integer('revision').notNull().default(0),
  expiresAt: integer('expires_at').notNull(),
});

export const players = sqliteTable('buzz_players', {
  tokenHash: text('token_hash').primaryKey(),
  code: text('code').notNull().references(() => rooms.code, { onDelete: 'cascade' }),
  team: integer('team').notNull(),
}, table => [uniqueIndex('buzz_room_team').on(table.code, table.team)]);
