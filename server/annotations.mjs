import { randomUUID } from 'node:crypto';

export function createAnnotationService(db, { ApiError, queryNote }) {
  db.exec(`CREATE TABLE IF NOT EXISTS annotations (
    id TEXT PRIMARY KEY, note_id TEXT NOT NULL REFERENCES notes(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    data TEXT NOT NULL, revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  ); CREATE INDEX IF NOT EXISTS annotations_owner_note ON annotations(user_id, note_id);`);
  const output = row => ({ ...JSON.parse(row.data), id: row.id, noteId: row.note_id, revision: row.revision, createdAt: row.created_at, updatedAt: row.updated_at });
  function list(userId, noteId) {
    if (noteId && !queryNote.get(noteId)) throw new ApiError(404, '笔记不存在。', 'NOTE_NOT_FOUND');
    const rows = noteId ? db.prepare('SELECT * FROM annotations WHERE user_id = ? AND note_id = ? ORDER BY created_at').all(userId, noteId)
      : db.prepare('SELECT * FROM annotations WHERE user_id = ? ORDER BY updated_at DESC LIMIT 100').all(userId);
    return rows.map(output);
  }
  function save(userId, noteId, body, id) {
    if (!queryNote.get(noteId)) throw new ApiError(404, '笔记不存在。', 'NOTE_NOT_FOUND');
    const row = id ? db.prepare('SELECT * FROM annotations WHERE id = ? AND user_id = ? AND note_id = ?').get(id, userId, noteId) : null;
    if (id && !row) throw new ApiError(404, '批注不存在。', 'ANNOTATION_NOT_FOUND');
    if (row && body.revision !== row.revision) throw new ApiError(409, '批注已更新，请刷新后重试。', 'REVISION_CONFLICT');
    const data = { ...(row ? JSON.parse(row.data) : {}), ...body };
    if (!['highlight', 'underline', 'note'].includes(data.kind) || !['yellow', 'green', 'blue', 'pink', 'purple'].includes(data.color)
      || typeof data.comment !== 'string' || data.comment.length > 20000) throw new ApiError(400, '批注格式无效。', 'INVALID_ANNOTATION');
    const anchor = data.anchor;
    if (!anchor || typeof anchor.quote !== 'string' || !anchor.quote.trim() || anchor.quote.length > 20000
      || !['prefix', 'suffix'].every(key => typeof anchor[key] === 'string' && anchor[key].length <= 100)
      || !Number.isSafeInteger(anchor.start) || anchor.start < 0 || !Number.isSafeInteger(anchor.end) || anchor.end <= anchor.start
      || anchor.end - anchor.start !== anchor.quote.length) throw new ApiError(400, '划选位置无效，请重新选择。', 'INVALID_ANCHOR');
    const clean = { kind: data.kind, color: data.color, comment: data.comment, anchor: { quote: anchor.quote, prefix: anchor.prefix, suffix: anchor.suffix, start: anchor.start, end: anchor.end } };
    const now = new Date().toISOString();
    if (row) db.prepare('UPDATE annotations SET data = ?, revision = revision + 1, updated_at = ? WHERE id = ?').run(JSON.stringify(clean), now, id);
    else {
      id = randomUUID();
      db.prepare('INSERT INTO annotations(id,note_id,user_id,data,created_at,updated_at) VALUES(?,?,?,?,?,?)').run(id, noteId, userId, JSON.stringify(clean), now, now);
    }
    return output(db.prepare('SELECT * FROM annotations WHERE id = ?').get(id));
  }
  function remove(userId, noteId, id, revision) {
    const row = db.prepare('SELECT * FROM annotations WHERE id = ? AND user_id = ? AND note_id = ?').get(id, userId, noteId);
    if (!row) throw new ApiError(404, '批注不存在。', 'ANNOTATION_NOT_FOUND');
    if (revision !== row.revision) throw new ApiError(409, '批注已更新，请刷新后重试。', 'REVISION_CONFLICT');
    db.prepare('DELETE FROM annotations WHERE id = ?').run(id);
  }
  return { list, save, remove };
}
