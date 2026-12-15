import crypto from 'node:crypto';

const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

function toPlain(res, row) {
  if (!row) return undefined;
  const obj = {};
  for (const col of res.columns) obj[col] = row[col];
  return obj;
}

export function createRepositories(db) {
  const one = async (sql, args = []) => {
    const res = await db.execute({ sql, args });
    return toPlain(res, res.rows[0]);
  };
  const all = async (sql, args = []) => {
    const res = await db.execute({ sql, args });
    return res.rows.map((r) => toPlain(res, r));
  };
  const run = async (sql, args = []) => db.execute({ sql, args });

  return {
    users: {
      findById: (id) => one(`SELECT id, email, name, role, created_at FROM users WHERE id = ?`, [id]),
      findByEmailWithHash: (email) => one(`SELECT * FROM users WHERE lower(email) = lower(?)`, [email]),
      getOwner: () => one(`SELECT id, email, name, role, created_at FROM users WHERE role = 'owner' LIMIT 1`),
      listAll: () => all(`
        SELECT u.id, u.email, u.name, u.role, u.created_at,
          (SELECT COUNT(*) FROM conversations c WHERE c.user_id = u.id) AS conversation_count,
          (SELECT COUNT(*) FROM messages m WHERE m.user_id = u.id) AS message_count
        FROM users u ORDER BY u.created_at DESC
      `),
      getPlatformStats: () => one(`
        SELECT
          (SELECT COUNT(*) FROM users) AS total_users,
          (SELECT COUNT(*) FROM conversations) AS total_conversations,
          (SELECT COUNT(*) FROM messages) AS total_messages,
          (SELECT COUNT(*) FROM tasks) AS total_tasks
      `),
      updateRole: async (userId, role) => (await run(`UPDATE users SET role = ? WHERE id = ?`, [role, userId])).rowsAffected > 0,
      deleteUser: async (userId) => (await run(`DELETE FROM users WHERE id = ?`, [userId])).rowsAffected > 0,
      updatePassword: (userId, passwordHash) => run(`UPDATE users SET password_hash = ? WHERE id = ?`, [passwordHash, userId]),
      async create({ email, name, passwordHash, role = 'user' }) {
        const id = uid();
        const now = nowIso();
        await db.batch([
          { sql: `INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)`, args: [id, email.trim().toLowerCase(), name.trim(), passwordHash, role, now] },
          { sql: `INSERT INTO user_settings (user_id, language, assistant_name, personality, custom_instructions, auto_memory, thinking_level, updated_at) VALUES (?, 'fa', 'RIWO AI', 'strategic', '', 1, 'LOW', ?)`, args: [id, now] }
        ], 'write');
        return this.findById(id);
      }
    },

    settings: {
      async get(userId) {
        let row = await one(`SELECT * FROM user_settings WHERE user_id = ?`, [userId]);
        if (!row) {
          const now = nowIso();
          await run(`INSERT INTO user_settings (user_id, language, assistant_name, personality, custom_instructions, auto_memory, thinking_level, updated_at) VALUES (?, 'fa', 'RIWO AI', 'strategic', '', 1, 'LOW', ?)`, [userId, now]);
          row = await one(`SELECT * FROM user_settings WHERE user_id = ?`, [userId]);
        }
        return { ...row, auto_memory: Boolean(row.auto_memory) };
      },
      async update(userId, patch) {
        const current = await this.get(userId);
        const next = {
          language: patch.language === 'en' ? 'en' : patch.language === 'fa' ? 'fa' : current.language,
          assistant_name: typeof patch.assistant_name === 'string' && patch.assistant_name.trim() ? patch.assistant_name.trim().slice(0, 60) : current.assistant_name,
          personality: ['strategic', 'concise', 'friendly', 'technical', 'executive'].includes(patch.personality) ? patch.personality : current.personality,
          custom_instructions: typeof patch.custom_instructions === 'string' ? patch.custom_instructions.slice(0, 2000) : current.custom_instructions,
          auto_memory: typeof patch.auto_memory === 'boolean' ? (patch.auto_memory ? 1 : 0) : (current.auto_memory ? 1 : 0),
          thinking_level: ['LOW', 'MEDIUM', 'HIGH', 'XHIGH'].includes(patch.thinking_level) ? patch.thinking_level : current.thinking_level,
          updated_at: nowIso()
        };
        await run(`UPDATE user_settings SET language = ?, assistant_name = ?, personality = ?, custom_instructions = ?, auto_memory = ?, thinking_level = ?, updated_at = ? WHERE user_id = ?`,
          [next.language, next.assistant_name, next.personality, next.custom_instructions, next.auto_memory, next.thinking_level, next.updated_at, userId]);
        return this.get(userId);
      }
    },

    conversations: {
      list: (userId) => all(`SELECT c.*, (SELECT content FROM messages m WHERE m.conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_message FROM conversations c WHERE c.user_id = ? ORDER BY c.updated_at DESC`, [userId]),
      get: (userId, id) => one(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`, [id, userId]),
      async create(userId, title = 'گفتگوی جدید') {
        const id = uid(), now = nowIso();
        await run(`INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`, [id, userId, title.slice(0, 120), now, now]);
        return this.get(userId, id);
      },
      async rename(userId, id, title) {
        const res = await run(`UPDATE conversations SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?`, [title.trim().slice(0, 120), nowIso(), id, userId]);
        return res.rowsAffected > 0 ? this.get(userId, id) : null;
      },
      delete: async (userId, id) => (await run(`DELETE FROM conversations WHERE id = ? AND user_id = ?`, [id, userId])).rowsAffected > 0
    },

    messages: {
      async listByConversation(userId, conversationId, limit = 100) {
        const rows = await all(`SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC LIMIT ?`, [conversationId, userId, limit]);
        return rows.map((r) => ({
          ...r,
          sources: safeJsonParse(r.sources_json, []),
          toolTrace: safeJsonParse(r.tool_trace_json, []),
          attachmentIds: safeJsonParse(r.attachment_ids_json, [])
        }));
      },
      async create({ conversationId, userId, role, content, sources = [], toolTrace = [], attachmentIds = [] }) {
        const id = uid(), now = nowIso();
        await db.batch([
          {
            sql: `INSERT INTO messages (id, conversation_id, user_id, role, content, sources_json, tool_trace_json, attachment_ids_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            args: [id, conversationId, userId, role, content, JSON.stringify(sources), JSON.stringify(toolTrace), JSON.stringify(attachmentIds), now]
          },
          { sql: `UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?`, args: [now, conversationId, userId] }
        ], 'write');
        return { id, conversation_id: conversationId, user_id: userId, role, content, sources, toolTrace, attachmentIds, created_at: now };
      }
    },

    memories: {
      list: (userId) => all(`SELECT * FROM memories WHERE user_id = ? ORDER BY created_at DESC`, [userId]),
      async create(userId, { content, category = 'general', source = 'user' }) {
        const id = uid(), now = nowIso();
        await run(`INSERT INTO memories (id, user_id, content, category, source, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
          [id, userId, content.trim().slice(0, 1000), category.trim().slice(0, 40) || 'general', source, now]);
        return one(`SELECT * FROM memories WHERE id = ?`, [id]);
      },
      delete: async (userId, id) => (await run(`DELETE FROM memories WHERE id = ? AND user_id = ?`, [id, userId])).rowsAffected > 0
    },

    tasks: {
      async list(userId) {
        const tasks = await all(`SELECT * FROM tasks WHERE user_id = ? ORDER BY updated_at DESC`, [userId]);
        return Promise.all(tasks.map(async (t) => ({ ...t, steps: await all(`SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_index ASC`, [t.id]) })));
      },
      async get(userId, id) {
        const task = await one(`SELECT * FROM tasks WHERE id = ? AND user_id = ?`, [id, userId]);
        if (!task) return null;
        return { ...task, steps: await all(`SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_index ASC`, [id]) };
      },
      async createWithSteps(userId, { conversationId = null, title, goal, steps = [], status = 'running' }) {
        const taskId = uid(), now = nowIso();
        const stmts = [{
          sql: `INSERT INTO tasks (id, user_id, conversation_id, title, goal, status, summary, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)`,
          args: [taskId, userId, conversationId ?? null, title.slice(0, 160), goal.slice(0, 1000), status, now, now]
        }];
        steps.forEach((step, idx) => {
          const stepTitle = typeof step === 'string' ? step : step.title;
          const toolName = typeof step === 'string' ? '' : (step.tool_name || '');
          stmts.push({
            sql: `INSERT INTO task_steps (id, task_id, step_index, title, tool_name, status, result_summary, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', '', ?)`,
            args: [uid(), taskId, idx, String(stepTitle).slice(0, 200), toolName, now]
          });
        });
        await db.batch(stmts, 'write');
        return this.get(userId, taskId);
      },
      async updateStatus(userId, taskId, status, summary = undefined) {
        const now = nowIso();
        if (summary !== undefined) {
          await run(`UPDATE tasks SET status = ?, summary = ?, updated_at = ? WHERE id = ? AND user_id = ?`, [status, summary, now, taskId, userId]);
        } else {
          await run(`UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?`, [status, now, taskId, userId]);
        }
        return this.get(userId, taskId);
      },
      async updateStep(userId, taskId, stepIndex, { status, resultSummary = '', toolName = undefined }) {
        const task = await this.get(userId, taskId);
        if (!task) return null;
        const now = nowIso();
        const stepSql = toolName !== undefined
          ? { sql: `UPDATE task_steps SET status = ?, result_summary = ?, tool_name = ?, updated_at = ? WHERE task_id = ? AND step_index = ?`, args: [status, resultSummary.slice(0, 1000), toolName, now, taskId, stepIndex] }
          : { sql: `UPDATE task_steps SET status = ?, result_summary = ?, updated_at = ? WHERE task_id = ? AND step_index = ?`, args: [status, resultSummary.slice(0, 1000), now, taskId, stepIndex] };
        await db.batch([stepSql, { sql: `UPDATE tasks SET updated_at = ? WHERE id = ?`, args: [now, taskId] }], 'write');
        return this.get(userId, taskId);
      },
      delete: async (userId, taskId) => (await run(`DELETE FROM tasks WHERE id = ? AND user_id = ?`, [taskId, userId])).rowsAffected > 0
    },

    approvals: {
      async listByUser(userId, status = null) {
        const rows = status
          ? await all(`SELECT * FROM approvals WHERE user_id = ? AND status = ? ORDER BY created_at DESC`, [userId, status])
          : await all(`SELECT * FROM approvals WHERE user_id = ? ORDER BY created_at DESC`, [userId]);
        return rows.map(parseApprovalRow);
      },
      async listByConversation(userId, conversationId) {
        return (await all(`SELECT * FROM approvals WHERE user_id = ? AND conversation_id = ? ORDER BY created_at DESC`, [userId, conversationId])).map(parseApprovalRow);
      },
      async get(userId, id) {
        const row = await one(`SELECT * FROM approvals WHERE id = ? AND user_id = ?`, [id, userId]);
        return row ? parseApprovalRow(row) : null;
      },
      async create(userId, { conversationId, taskId = null, actionType, toolName, title, description, payload = {}, agentContext = {} }) {
        const id = uid(), now = nowIso();
        await run(`
          INSERT INTO approvals (id, user_id, conversation_id, task_id, action_type, tool_name, title, description, payload_json, agent_context_json, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
        `, [id, userId, conversationId, taskId ?? null, actionType, toolName, title.slice(0, 180), description.slice(0, 1500), JSON.stringify(payload), JSON.stringify(agentContext), now]);
        return this.get(userId, id);
      },
      async resolve(userId, id, { status, resolutionNote = '' }) {
        await run(`UPDATE approvals SET status = ?, resolution_note = ?, resolved_at = ? WHERE id = ? AND user_id = ?`, [status, resolutionNote.slice(0, 1000), nowIso(), id, userId]);
        return this.get(userId, id);
      }
    },

    passwordResets: {
      async create({ userId, email, codeHash, expiresAt }) {
        const id = uid();
        await run(`INSERT INTO password_resets (id, user_id, email, code_hash, expires_at, used_at, created_at) VALUES (?, ?, ?, ?, ?, NULL, ?)`,
          [id, userId, email.trim().toLowerCase(), codeHash, expiresAt, nowIso()]);
        return id;
      },
      findValid: (email, codeHash) => one(
        `SELECT * FROM password_resets WHERE lower(email) = lower(?) AND code_hash = ? AND used_at IS NULL AND expires_at > ? ORDER BY created_at DESC LIMIT 1`,
        [email.trim(), codeHash, nowIso()]
      ),
      markUsed: (id) => run(`UPDATE password_resets SET used_at = ? WHERE id = ?`, [nowIso(), id])
    },

    attachments: {
      async create(userId, { conversationId = null, originalName, storedName, mimeType, sizeBytes }) {
        const id = uid(), now = nowIso();
        await run(`INSERT INTO attachments (id, user_id, conversation_id, original_name, stored_name, mime_type, size_bytes, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [id, userId, conversationId ?? null, originalName, storedName, mimeType, sizeBytes, now]);
        return this.get(userId, id);
      },
      get: (userId, id) => one(`SELECT * FROM attachments WHERE id = ? AND user_id = ?`, [id, userId]),
      async getMany(userId, ids = []) {
        if (!Array.isArray(ids) || ids.length === 0) return [];
        return (await Promise.all(ids.map((id) => this.get(userId, id)))).filter(Boolean);
      }
    }
  };
}

function parseApprovalRow(row) {
  return { ...row, payload: safeJsonParse(row.payload_json, {}), agentContext: safeJsonParse(row.agent_context_json, {}) };
}
function safeJsonParse(str, fallback) {
  try { return JSON.parse(str); } catch { return fallback; }
}
