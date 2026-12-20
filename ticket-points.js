import { DatabaseSync } from 'node:sqlite';

let database;

function pointsDatabase() {
  if (!database) {
    database = new DatabaseSync('ticket-points.sqlite');
    database.exec(`CREATE TABLE IF NOT EXISTS ticket_point_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      guild_id TEXT NOT NULL,
      ticket_id TEXT NOT NULL,
      actor_id TEXT NOT NULL,
      credited_user_id TEXT NOT NULL,
      action TEXT NOT NULL,
      points INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ticket_point_events_guild_user_time
      ON ticket_point_events (guild_id, credited_user_id, created_at);
    CREATE TABLE IF NOT EXISTS ticket_settings (
      guild_id TEXT PRIMARY KEY,
      first_staff_message_claims INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ticket_claims (
      ticket_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      claimer_id TEXT,
      first_claimer_id TEXT
    );
    CREATE TABLE IF NOT EXISTS ticket_lock_settings (
      guild_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ticket_support_reason_settings (
      guild_id TEXT PRIMARY KEY,
      enabled INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ticket_staff_roles (
      guild_id TEXT NOT NULL,
      role_id TEXT NOT NULL,
      priority INTEGER NOT NULL,
      PRIMARY KEY (guild_id, role_id)
    );
    CREATE TABLE IF NOT EXISTS ticket_staff_role_slots (
      guild_id TEXT PRIMARY KEY,
      slot_count INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ticket_primary_staff_roles (
      guild_id TEXT PRIMARY KEY,
      role_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ticket_primary_high_staff_roles (
      guild_id TEXT PRIMARY KEY,
      role_id TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS ticket_log_channels (
      guild_id TEXT PRIMARY KEY,
      general_channel_id TEXT,
      report_channel_id TEXT
    );
    CREATE TABLE IF NOT EXISTS ticket_destination_categories (
      guild_id TEXT NOT NULL, ticket_type TEXT NOT NULL, channel_id TEXT NOT NULL,
      PRIMARY KEY (guild_id, ticket_type)
    );
    CREATE TABLE IF NOT EXISTS ticket_member_locks (
      ticket_id TEXT NOT NULL,
      user_id TEXT NOT NULL,
      original_send_state INTEGER NOT NULL,
      PRIMARY KEY (ticket_id, user_id)
    );
    CREATE TABLE IF NOT EXISTS ticket_close_requests (
      ticket_id TEXT PRIMARY KEY,
      requester_id TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      due_at INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ticket_ratings (
      ticket_id TEXT PRIMARY KEY,
      guild_id TEXT NOT NULL,
      owner_id TEXT NOT NULL,
      ticket_name TEXT NOT NULL,
      category TEXT NOT NULL,
      staff_json TEXT NOT NULL,
      selected_staff_id TEXT,
      stars INTEGER,
      reason TEXT,
      improvement TEXT,
      created_at INTEGER NOT NULL,
      rated_at INTEGER
    );`);
    const closeRequestColumns = database.prepare('PRAGMA table_info(ticket_close_requests)').all();
    if (!closeRequestColumns.some(({ name }) => name === 'due_at')) {
      database.exec('ALTER TABLE ticket_close_requests ADD COLUMN due_at INTEGER NOT NULL DEFAULT 0');
    }
    const ticketRatingColumns = database.prepare('PRAGMA table_info(ticket_ratings)').all();
    if (!ticketRatingColumns.some(({ name }) => name === 'improvement')) {
      database.exec('ALTER TABLE ticket_ratings ADD COLUMN improvement TEXT');
    }
  }
  return database;
}

export function getTicketDestinationCategory(guildId, type) {
  return pointsDatabase().prepare('SELECT channel_id FROM ticket_destination_categories WHERE guild_id = ? AND ticket_type = ?')
    .get(guildId, type)?.channel_id ?? null;
}

export function setTicketDestinationCategory(guildId, type, channelId) {
  pointsDatabase().prepare(`INSERT INTO ticket_destination_categories (guild_id, ticket_type, channel_id) VALUES (?, ?, ?)
    ON CONFLICT(guild_id, ticket_type) DO UPDATE SET channel_id = excluded.channel_id`).run(guildId, type, channelId);
}

function periodStarts(now = new Date()) {
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const daysSinceMonday = (now.getUTCDay() + 6) % 7;
  const weekStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - daysSinceMonday);
  return { monthStart, weekStart };
}

export function recordTicketPoints({ guildId, ticketId, actorId, claimantId = null, action, points }) {
  if (!guildId || !ticketId || !actorId || !action || !Number.isInteger(points) || points <= 0) return;
  pointsDatabase().prepare(`INSERT INTO ticket_point_events
    (guild_id, ticket_id, actor_id, credited_user_id, action, points, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(guildId, ticketId, actorId, claimantId ?? actorId, action, points, Date.now());
}

export function isFirstStaffMessageClaimEnabled(guildId) {
  return Boolean(pointsDatabase().prepare(`SELECT first_staff_message_claims
    FROM ticket_settings WHERE guild_id = ?`).get(guildId)?.first_staff_message_claims ?? 0);
}

export function isSupportReasonRequired(guildId) {
  return Boolean(pointsDatabase().prepare('SELECT enabled FROM ticket_support_reason_settings WHERE guild_id = ?')
    .get(guildId)?.enabled ?? 0);
}

export function setSupportReasonRequired(guildId, enabled) {
  pointsDatabase().prepare(`INSERT INTO ticket_support_reason_settings (guild_id, enabled) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET enabled = excluded.enabled`).run(guildId, enabled ? 1 : 0);
}

export function setFirstStaffMessageClaimEnabled(guildId, enabled) {
  pointsDatabase().prepare(`INSERT INTO ticket_settings (guild_id, first_staff_message_claims)
    VALUES (?, ?) ON CONFLICT(guild_id) DO UPDATE SET
    first_staff_message_claims = excluded.first_staff_message_claims`)
    .run(guildId, enabled ? 1 : 0);
}

export function isLockFirstEnabled(guildId) {
  return Boolean(pointsDatabase().prepare('SELECT enabled FROM ticket_lock_settings WHERE guild_id = ?')
    .get(guildId)?.enabled ?? 0);
}

export function setLockFirstEnabled(guildId, enabled) {
  pointsDatabase().prepare(`INSERT INTO ticket_lock_settings (guild_id, enabled) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET enabled = excluded.enabled`)
    .run(guildId, enabled ? 1 : 0);
}

export function getTicketStaffRoles(guildId) {
  return pointsDatabase().prepare(`SELECT role_id, priority FROM ticket_staff_roles
    WHERE guild_id = ? ORDER BY priority ASC, role_id ASC`).all(guildId);
}

export function getTicketStaffRoleSlotCount(guildId) {
  const storedCount = pointsDatabase().prepare('SELECT slot_count FROM ticket_staff_role_slots WHERE guild_id = ?')
    .get(guildId)?.slot_count;
  if (storedCount !== undefined) return storedCount;
  const highestUsedSlot = pointsDatabase().prepare(`SELECT MAX(priority) AS highest_slot FROM ticket_staff_roles
    WHERE guild_id = ? AND priority BETWEEN 1 AND 20`).get(guildId)?.highest_slot ?? 0;
  return Math.max(1, highestUsedSlot);
}

export function setTicketStaffRoleSlotCount(guildId, slotCount) {
  const boundedCount = Math.max(0, Math.min(20, Math.trunc(slotCount)));
  pointsDatabase().prepare(`INSERT INTO ticket_staff_role_slots (guild_id, slot_count) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET slot_count = excluded.slot_count`)
    .run(guildId, boundedCount);
  return boundedCount;
}

export function removeTicketStaffRolePlace(guildId, slot) {
  const db = pointsDatabase();
  const slotCount = getTicketStaffRoleSlotCount(guildId);
  if (!Number.isInteger(slot) || slot < 1 || slot > slotCount || slotCount < 1) return false;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM ticket_staff_roles WHERE guild_id = ? AND priority = ?').run(guildId, slot);
    db.prepare('UPDATE ticket_staff_roles SET priority = priority - 1 WHERE guild_id = ? AND priority > ? AND priority <= ?')
      .run(guildId, slot, slotCount);
    setTicketStaffRoleSlotCount(guildId, slotCount - 1);
    db.exec('COMMIT');
    return true;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function setTicketStaffRole(guildId, roleId, priority) {
  pointsDatabase().prepare(`INSERT INTO ticket_staff_roles (guild_id, role_id, priority) VALUES (?, ?, ?)
    ON CONFLICT(guild_id, role_id) DO UPDATE SET priority = excluded.priority`)
    .run(guildId, roleId, priority);
}

export function removeTicketStaffRole(guildId, roleId) {
  return pointsDatabase().prepare('DELETE FROM ticket_staff_roles WHERE guild_id = ? AND role_id = ?')
    .run(guildId, roleId).changes > 0;
}

export function getTicketPrimaryStaffRole(guildId) {
  return pointsDatabase().prepare('SELECT role_id FROM ticket_primary_staff_roles WHERE guild_id = ?')
    .get(guildId)?.role_id ?? null;
}

export function setTicketPrimaryStaffRole(guildId, roleId) {
  pointsDatabase().prepare(`INSERT INTO ticket_primary_staff_roles (guild_id, role_id) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET role_id = excluded.role_id`).run(guildId, roleId);
}

export function clearTicketPrimaryStaffRole(guildId) {
  return pointsDatabase().prepare('DELETE FROM ticket_primary_staff_roles WHERE guild_id = ?')
    .run(guildId).changes > 0;
}

export function getTicketPrimaryHighStaffRole(guildId) {
  return pointsDatabase().prepare('SELECT role_id FROM ticket_primary_high_staff_roles WHERE guild_id = ?')
    .get(guildId)?.role_id ?? null;
}

export function setTicketPrimaryHighStaffRole(guildId, roleId) {
  pointsDatabase().prepare(`INSERT INTO ticket_primary_high_staff_roles (guild_id, role_id) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET role_id = excluded.role_id`).run(guildId, roleId);
}

export function clearTicketPrimaryHighStaffRole(guildId) {
  return pointsDatabase().prepare('DELETE FROM ticket_primary_high_staff_roles WHERE guild_id = ?')
    .run(guildId).changes > 0;
}

export function getTicketLogChannels(guildId) {
  return pointsDatabase().prepare('SELECT general_channel_id, report_channel_id FROM ticket_log_channels WHERE guild_id = ?')
    .get(guildId) ?? { general_channel_id: null, report_channel_id: null };
}

export function setTicketLogChannel(guildId, channelType, channelId) {
  if (!['general', 'report'].includes(channelType)) throw new TypeError('Unknown ticket log channel type.');
  const column = channelType === 'report' ? 'report_channel_id' : 'general_channel_id';
  pointsDatabase().prepare(`INSERT INTO ticket_log_channels (guild_id, ${column}) VALUES (?, ?)
    ON CONFLICT(guild_id) DO UPDATE SET ${column} = excluded.${column}`)
    .run(guildId, channelId);
}

export function getTicketCloseRequest(ticketId) {
  return pointsDatabase().prepare(`SELECT requester_id, reason, created_at, due_at
    FROM ticket_close_requests WHERE ticket_id = ?`).get(ticketId) ?? null;
}

export function setTicketCloseRequest(ticketId, requesterId, reason, dueAt) {
  pointsDatabase().prepare(`INSERT INTO ticket_close_requests (ticket_id, requester_id, reason, created_at, due_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(ticket_id) DO UPDATE SET
    requester_id = excluded.requester_id, reason = excluded.reason,
    created_at = excluded.created_at, due_at = excluded.due_at`)
    .run(ticketId, requesterId, reason, Date.now(), dueAt);
}

export function tryCreateTicketCloseRequest(ticketId, requesterId, reason, dueAt) {
  return pointsDatabase().prepare(`INSERT INTO ticket_close_requests
    (ticket_id, requester_id, reason, created_at, due_at)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(ticket_id) DO NOTHING`)
    .run(ticketId, requesterId, reason, Date.now(), dueAt).changes === 1;
}

export function clearTicketCloseRequest(ticketId) {
  pointsDatabase().prepare('DELETE FROM ticket_close_requests WHERE ticket_id = ?').run(ticketId);
}

export function createTicketRating({ ticketId, guildId, ownerId, ticketName, category, staff }) {
  if (!ticketId || !guildId || !ownerId || !Array.isArray(staff)) return false;
  const eligibleStaff = [...new Map(staff.filter((member) => /^\d{17,20}$/.test(member?.id ?? ''))
    .map((member) => [member.id, { id: member.id, name: String(member.name ?? member.id).slice(0, 100) }])).values()];
  pointsDatabase().prepare(`INSERT OR IGNORE INTO ticket_ratings
    (ticket_id, guild_id, owner_id, ticket_name, category, staff_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run(ticketId, guildId, ownerId, String(ticketName ?? 'ticket').slice(0, 100),
      String(category ?? 'Ticket').slice(0, 100), JSON.stringify(eligibleStaff), Date.now());
  return getTicketRating(ticketId);
}

export function getTicketRating(ticketId) {
  const row = pointsDatabase().prepare(`SELECT ticket_id, guild_id, owner_id, ticket_name, category,
    staff_json, selected_staff_id, stars, reason, improvement, created_at, rated_at
    FROM ticket_ratings WHERE ticket_id = ?`).get(ticketId);
  if (!row) return null;
  return {
    ticketId: row.ticket_id,
    guildId: row.guild_id,
    ownerId: row.owner_id,
    ticketName: row.ticket_name,
    category: row.category,
    staff: JSON.parse(row.staff_json),
    selectedStaffId: row.selected_staff_id,
    stars: row.stars,
    reason: row.reason,
    improvement: row.improvement,
    createdAt: row.created_at,
    ratedAt: row.rated_at,
  };
}

export function saveTicketRating({ ticketId, ownerId, staffId, stars, reason, improvement }) {
  if (!Number.isInteger(stars) || stars < 1 || stars > 5) return false;
  const rating = getTicketRating(ticketId);
  if (!rating || rating.ownerId !== ownerId || rating.stars !== null ||
      !rating.staff.some((member) => member.id === staffId)) return false;
  return pointsDatabase().prepare(`UPDATE ticket_ratings SET selected_staff_id = ?, stars = ?,
    reason = ?, improvement = ?, rated_at = ? WHERE ticket_id = ? AND owner_id = ? AND stars IS NULL`)
    .run(staffId, stars, String(reason ?? '').slice(0, 1000), String(improvement ?? '').slice(0, 1000),
      Date.now(), ticketId, ownerId).changes === 1;
}

export function getTicketMemberLocks(ticketId) {
  return pointsDatabase().prepare(`SELECT user_id, original_send_state FROM ticket_member_locks
    WHERE ticket_id = ?`).all(ticketId);
}

export function saveTicketMemberLock(ticketId, userId, originalSendState) {
  pointsDatabase().prepare(`INSERT OR IGNORE INTO ticket_member_locks
    (ticket_id, user_id, original_send_state) VALUES (?, ?, ?)`)
    .run(ticketId, userId, originalSendState);
}

export function deleteTicketMemberLock(ticketId, userId) {
  pointsDatabase().prepare('DELETE FROM ticket_member_locks WHERE ticket_id = ? AND user_id = ?')
    .run(ticketId, userId);
}

export function clearTicketMemberLocks(ticketId) {
  pointsDatabase().prepare('DELETE FROM ticket_member_locks WHERE ticket_id = ?').run(ticketId);
}

export function getTicketClaimState(ticketId) {
  return pointsDatabase().prepare(`SELECT claimer_id, first_claimer_id
    FROM ticket_claims WHERE ticket_id = ?`).get(ticketId) ?? null;
}

export function ensureTicketClaimState(ticketId, guildId, claimerId = null, firstClaimerId = null) {
  pointsDatabase().prepare(`INSERT OR IGNORE INTO ticket_claims
    (ticket_id, guild_id, claimer_id, first_claimer_id) VALUES (?, ?, ?, ?)`)
    .run(ticketId, guildId, claimerId, firstClaimerId);
}

export function trySetTicketClaim(ticketId, guildId, userId) {
  return pointsDatabase().prepare(`INSERT INTO ticket_claims
      (ticket_id, guild_id, claimer_id, first_claimer_id) VALUES (?, ?, ?, ?)
    ON CONFLICT(ticket_id) DO UPDATE SET
      claimer_id = excluded.claimer_id,
      first_claimer_id = COALESCE(ticket_claims.first_claimer_id, excluded.first_claimer_id)
    WHERE ticket_claims.claimer_id IS NULL
    RETURNING first_claimer_id`)
    .get(ticketId, guildId, userId, userId) ?? null;
}

export function tryClearTicketClaim(ticketId, userId) {
  return pointsDatabase().prepare(`UPDATE ticket_claims SET claimer_id = NULL
    WHERE ticket_id = ? AND claimer_id = ? RETURNING first_claimer_id`)
    .get(ticketId, userId) ?? null;
}

export function getTicketPointTotals(guildId, userId, now = new Date()) {
  const { monthStart, weekStart } = periodStarts(now);
  return pointsDatabase().prepare(`SELECT
    COALESCE(SUM(points), 0) AS lifetime,
    COALESCE(SUM(CASE WHEN created_at >= ? THEN points ELSE 0 END), 0) AS monthly,
    COALESCE(SUM(CASE WHEN created_at >= ? THEN points ELSE 0 END), 0) AS weekly
    FROM ticket_point_events WHERE guild_id = ? AND credited_user_id = ?`)
    .get(monthStart, weekStart, guildId, userId);
}

export function getTicketPointsLeaderboard(guildId, period = 'lifetime', limit = 9, now = new Date()) {
  const { monthStart, weekStart } = periodStarts(now);
  const safeLimit = Math.max(1, Math.min(5000, Math.trunc(limit)));
  const sortBy = { lifetime: 'lifetime', monthly: 'monthly', weekly: 'weekly' }[period] ?? 'lifetime';
  return pointsDatabase().prepare(`SELECT credited_user_id AS user_id,
    SUM(points) AS lifetime,
    SUM(CASE WHEN created_at >= ? THEN points ELSE 0 END) AS monthly,
    SUM(CASE WHEN created_at >= ? THEN points ELSE 0 END) AS weekly
    FROM ticket_point_events WHERE guild_id = ?
    GROUP BY credited_user_id
    ORDER BY ${sortBy} DESC, lifetime DESC, monthly DESC, weekly DESC, credited_user_id ASC LIMIT ?`)
    .all(monthStart, weekStart, guildId, safeLimit);
}
