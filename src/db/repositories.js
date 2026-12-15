import crypto from 'node:crypto';

const uid = () => crypto.randomUUID();
const nowIso = () => new Date().toISOString();

export function createRepositories(db) {
  return {
    users: {
      findById(id) {
        return db.prepare(`SELECT id, email, name, role, created_at FROM users WHERE id = ?`).get(id);
      },
      findByEmailWithHash(email) {
        return db.prepare(`SELECT * FROM users WHERE lower(email) = lower(?)`).get(email);
      },
      getOwner() {
        return db.prepare(`SELECT id, email, name, role, created_at FROM users WHERE role = 'owner' LIMIT 1`).get();
      },
      create({ email, name, passwordHash, role = 'user' }) {
        const id = uid();
        const now = nowIso();
        db.prepare(`INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?, ?)`).run(
          id, email.trim().toLowerCase(), name.trim(), passwordHash, role, now
        );
        db.prepare(`
          INSERT INTO user_settings (user_id, language, assistant_name, personality, custom_instructions, auto_memory, thinking_level, updated_at)
          VALUES (?, 'fa', 'RIWO AI', 'strategic', '', 1, 'MEDIUM', ?)
        `).run(id, now);
        return this.findById(id);
      }
    },

    settings: {
      get(userId) {
        let row = db.prepare(`SELECT * FROM user_settings WHERE user_id = ?`).get(userId);
        if (!row) {
          const now = nowIso();
          db.prepare(`
            INSERT INTO user_settings (user_id, language, assistant_name, personality, custom_instructions, auto_memory, thinking_level, updated_at)
            VALUES (?, 'fa', 'RIWO AI', 'strategic', '', 1, 'MEDIUM', ?)
          `).run(userId, now);
          row = db.prepare(`SELECT * FROM user_settings WHERE user_id = ?`).get(userId);
        }
        return { ...row, auto_memory: Boolean(row.auto_memory) };
      },
      update(userId, patch) {
        const current = this.get(userId);
        const next = {
          language: patch.language === 'en' ? 'en' : patch.language === 'fa' ? 'fa' : current.language,
          assistant_name: typeof patch.assistant_name === 'string' && patch.assistant_name.trim()
            ? patch.assistant_name.trim().slice(0, 60) : current.assistant_name,
          personality: ['strategic', 'concise', 'friendly', 'technical', 'executive'].includes(patch.personality)
            ? patch.personality : current.personality,
          custom_instructions: typeof patch.custom_instructions === 'string'
            ? patch.custom_instructions.slice(0, 2000) : current.custom_instructions,
          auto_memory: typeof patch.auto_memory === 'boolean' ? (patch.auto_memory ? 1 : 0) : (current.auto_memory ? 1 : 0),
          thinking_level: ['LOW', 'MEDIUM', 'HIGH'].includes(patch.thinking_level) ? patch.thinking_level : current.thinking_level,
          updated_at: nowIso()
        };
        db.prepare(`
          UPDATE user_settings
          SET language = ?, assistant_name = ?, personality = ?, custom_instructions = ?, auto_memory = ?, thinking_level = ?, updated_at = ?
          WHERE user_id = ?
        `).run(next.language, next.assistant_name, next.personality, next.custom_instructions, next.auto_memory, next.thinking_level, next.updated_at, userId);
        return this.get(userId);
      }
    },

    conversations: {
      list(userId) {
        return db.prepare(`
          SELECT c.*, (SELECT content FROM messages m WHERE m.conversation_id = c.id ORDER BY created_at DESC LIMIT 1) AS last_message
          FROM conversations c WHERE c.user_id = ? ORDER BY c.updated_at DESC
        `).all(userId);
      },
      get(userId, id) {
        return db.prepare(`SELECT * FROM conversations WHERE id = ? AND user_id = ?`).get(id, userId);
      },
      create(userId, title = 'گفتگوی جدید') {
        const id = uid();
        const now = nowIso();
        db.prepare(`INSERT INTO conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)`).run(
          id, userId, title.slice(0, 120), now, now
        );
        return this.get(userId, id);
      },
      rename(userId, id, title) {
        const now = nowIso();
        const info = db.prepare(`UPDATE conversations SET title = ?, updated_at = ? WHERE id = ? AND user_id = ?`)
          .run(title.trim().slice(0, 120), now, id, userId);
        return info.changes > 0 ? this.get(userId, id) : null;
      },
      delete(userId, id) {
        return db.prepare(`DELETE FROM conversations WHERE id = ? AND user_id = ?`).run(id, userId).changes > 0;
      }
    },

    messages: {
      listByConversation(userId, conversationId, limit = 100) {
        const rows = db.prepare(`
          SELECT * FROM messages WHERE conversation_id = ? AND user_id = ? ORDER BY created_at ASC LIMIT ?
        `).all(conversationId, userId, limit);
        return rows.map((r) => ({
          ...r,
          sources: safeJsonParse(r.sources_json, []),
          toolTrace: safeJsonParse(r.tool_trace_json, []),
          attachmentIds: safeJsonParse(r.attachment_ids_json, [])
        }));
      },
      create({ conversationId, userId, role, content, sources = [], toolTrace = [], attachmentIds = [] }) {
        const id = uid();
        const now = nowIso();
        db.prepare(`
          INSERT INTO messages (id, conversation_id, user_id, role, content, sources_json, tool_trace_json, attachment_ids_json, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, conversationId, userId, role, content, JSON.stringify(sources), JSON.stringify(toolTrace), JSON.stringify(attachmentIds), now);
        db.prepare(`UPDATE conversations SET updated_at = ? WHERE id = ? AND user_id = ?`).run(now, conversationId, userId);
        return { id, conversation_id: conversationId, user_id: userId, role, content, sources, toolTrace, attachmentIds, created_at: now };
      }
    },

    memories: {
      list(userId) {
        return db.prepare(`SELECT * FROM memories WHERE user_id = ? ORDER BY created_at DESC`).all(userId);
      },
      create(userId, { content, category = 'general', source = 'user' }) {
        const id = uid();
        const now = nowIso();
        db.prepare(`INSERT INTO memories (id, user_id, content, category, source, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .run(id, userId, content.trim().slice(0, 1000), category.trim().slice(0, 40) || 'general', source, now);
        return db.prepare(`SELECT * FROM memories WHERE id = ?`).get(id);
      },
      delete(userId, id) {
        return db.prepare(`DELETE FROM memories WHERE id = ? AND user_id = ?`).run(id, userId).changes > 0;
      }
    },

    tasks: {
      list(userId) {
        const tasks = db.prepare(`SELECT * FROM tasks WHERE user_id = ? ORDER BY updated_at DESC`).all(userId);
        const stmtSteps = db.prepare(`SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_index ASC`);
        return tasks.map((t) => ({ ...t, steps: stmtSteps.all(t.id) }));
      },
      get(userId, id) {
        const task = db.prepare(`SELECT * FROM tasks WHERE id = ? AND user_id = ?`).get(id, userId);
        if (!task) return null;
        return { ...task, steps: db.prepare(`SELECT * FROM task_steps WHERE task_id = ? ORDER BY step_index ASC`).all(id) };
      },
      createWithSteps(userId, { conversationId = null, title, goal, steps = [], status = 'running' }) {
        const taskId = uid();
        const now = nowIso();
        db.exec('BEGIN');
        try {
          db.prepare(`
            INSERT INTO tasks (id, user_id, conversation_id, title, goal, status, summary, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, '', ?, ?)
          `).run(taskId, userId, conversationId, title.slice(0, 160), goal.slice(0, 1000), status, now, now);

          const insertStep = db.prepare(`
            INSERT INTO task_steps (id, task_id, step_index, title, tool_name, status, result_summary, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, '', ?)
          `);

          steps.forEach((step, idx) => {
            const stepTitle = typeof step === 'string' ? step : step.title;
            const toolName = typeof step === 'string' ? '' : (step.tool_name || '');
            insertStep.run(uid(), taskId, idx, String(stepTitle).slice(0, 200), toolName, 'pending', now);
          });
          db.exec('COMMIT');
        } catch (err) {
          db.exec('ROLLBACK');
          throw err;
        }
        return this.get(userId, taskId);
      },
      updateStatus(userId, taskId, status, summary = undefined) {
        const now = nowIso();
        if (summary !== undefined) {
          db.prepare(`UPDATE tasks SET status = ?, summary = ?, updated_at = ? WHERE id = ? AND user_id = ?`).run(status, summary, now, taskId, userId);
        } else {
          db.prepare(`UPDATE tasks SET status = ?, updated_at = ? WHERE id = ? AND user_id = ?`).run(status, now, taskId, userId);
        }
        return this.get(userId, taskId);
      },
      updateStep(userId, taskId, stepIndex, { status, resultSummary = '', toolName = undefined }) {
        const task = this.get(userId, taskId);
        if (!task) return null;
        const now = nowIso();
        if (toolName !== undefined) {
          db.prepare(`UPDATE task_steps SET status = ?, result_summary = ?, tool_name = ?, updated_at = ? WHERE task_id = ? AND step_index = ?`)
            .run(status, resultSummary.slice(0, 1000), toolName, now, taskId, stepIndex);
        } else {
          db.prepare(`UPDATE task_steps SET status = ?, result_summary = ?, updated_at = ? WHERE task_id = ? AND step_index = ?`)
            .run(status, resultSummary.slice(0, 1000), now, taskId, stepIndex);
        }
        db.prepare(`UPDATE tasks SET updated_at = ? WHERE id = ?`).run(now, taskId);
        return this.get(userId, taskId);
      },
      delete(userId, taskId) {
        return db.prepare(`DELETE FROM tasks WHERE id = ? AND user_id = ?`).run(taskId, userId).changes > 0;
      }
    },

    approvals: {
      listByUser(userId, status = null) {
        const rows = status
          ? db.prepare(`SELECT * FROM approvals WHERE user_id = ? AND status = ? ORDER BY created_at DESC`).all(userId, status)
          : db.prepare(`SELECT * FROM approvals WHERE user_id = ? ORDER BY created_at DESC`).all(userId);
        return rows.map(parseApprovalRow);
      },
      listByConversation(userId, conversationId) {
        return db.prepare(`SELECT * FROM approvals WHERE user_id = ? AND conversation_id = ? ORDER BY created_at DESC`)
          .all(userId, conversationId).map(parseApprovalRow);
      },
      get(userId, id) {
        const row = db.prepare(`SELECT * FROM approvals WHERE id = ? AND user_id = ?`).get(id, userId);
        return row ? parseApprovalRow(row) : null;
      },
      create(userId, { conversationId, taskId = null, actionType, toolName, title, description, payload = {}, agentContext = {} }) {
        const id = uid();
        const now = nowIso();
        db.prepare(`
          INSERT INTO approvals (id, user_id, conversation_id, task_id, action_type, tool_name, title, description, payload_json, agent_context_json, status, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)
        `).run(id, userId, conversationId, taskId, actionType, toolName, title.slice(0, 180), description.slice(0, 1500), JSON.stringify(payload), JSON.stringify(agentContext), now);
        return this.get(userId, id);
      },
      resolve(userId, id, { status, resolutionNote = '' }) {
        const now = nowIso();
        db.prepare(`UPDATE approvals SET status = ?, resolution_note = ?, resolved_at = ? WHERE id = ? AND user_id = ?`)
          .run(status, resolutionNote.slice(0, 1000), now, id, userId);
        return this.get(userId, id);
      }
    },

    attachments: {
      create(userId, { conversationId = null, originalName, storedName, mimeType, sizeBytes }) {
        const id = uid();
        const now = nowIso();
        db.prepare(`
          INSERT INTO attachments (id, user_id, conversation_id, original_name, stored_name, mime_type, size_bytes, created_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, userId, conversationId, originalName, storedName, mimeType, sizeBytes, now);
        return this.get(userId, id);
      },
      get(userId, id) {
        return db.prepare(`SELECT * FROM attachments WHERE id = ? AND user_id = ?`).get(id, userId);
      },
      getMany(userId, ids = []) {
        if (!Array.isArray(ids) || ids.length === 0) return [];
        return ids.map((id) => this.get(userId, id)).filter(Boolean);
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
