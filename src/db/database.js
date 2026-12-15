import { createClient } from '@libsql/client';
import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config/env.js';
import { hashPassword } from '../services/authService.js';

let dbInstance = null;

export async function initDatabase(dbPath = env.dbPath) {
  const useRemote = Boolean(env.tursoDatabaseUrl) && dbPath !== ':memory:';
  if (!useRemote && dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = useRemote
    ? createClient({ url: env.tursoDatabaseUrl, authToken: env.tursoAuthToken || undefined })
    : createClient({ url: dbPath === ':memory:' ? ':memory:' : `file:${dbPath}` });

  if (!useRemote) {
    await db.execute('PRAGMA foreign_keys = ON');
  }

  await db.executeMultiple(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT UNIQUE NOT NULL,
      name TEXT NOT NULL,
      password_hash TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS user_settings (
      user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      language TEXT NOT NULL DEFAULT 'fa',
      assistant_name TEXT NOT NULL DEFAULT 'RIWO AI',
      personality TEXT NOT NULL DEFAULT 'strategic',
      custom_instructions TEXT NOT NULL DEFAULT '',
      auto_memory INTEGER NOT NULL DEFAULT 1,
      thinking_level TEXT NOT NULL DEFAULT 'LOW',
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS conversations (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_conversations_user ON conversations(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS messages (
      id TEXT PRIMARY KEY,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant', 'system')),
      content TEXT NOT NULL,
      sources_json TEXT NOT NULL DEFAULT '[]',
      tool_trace_json TEXT NOT NULL DEFAULT '[]',
      attachment_ids_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_messages_conv ON messages(conversation_id, created_at ASC);

    CREATE TABLE IF NOT EXISTS memories (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      content TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      source TEXT NOT NULL DEFAULT 'user',
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_memories_user ON memories(user_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      goal TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('pending', 'running', 'awaiting_approval', 'completed', 'failed')),
      summary TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_tasks_user ON tasks(user_id, updated_at DESC);

    CREATE TABLE IF NOT EXISTS task_steps (
      id TEXT PRIMARY KEY,
      task_id TEXT NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
      step_index INTEGER NOT NULL,
      title TEXT NOT NULL,
      tool_name TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL CHECK(status IN ('pending', 'running', 'awaiting_approval', 'completed', 'failed')),
      result_summary TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_task_steps_task ON task_steps(task_id, step_index ASC);

    CREATE TABLE IF NOT EXISTS approvals (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
      task_id TEXT REFERENCES tasks(id) ON DELETE SET NULL,
      action_type TEXT NOT NULL,
      tool_name TEXT NOT NULL,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      payload_json TEXT NOT NULL DEFAULT '{}',
      agent_context_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'rejected', 'executed', 'failed')),
      resolution_note TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_approvals_user ON approvals(user_id, status, created_at DESC);

    CREATE TABLE IF NOT EXISTS password_resets (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      email TEXT NOT NULL,
      code_hash TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_resets_email ON password_resets(email, created_at DESC);

    CREATE TABLE IF NOT EXISTS attachments (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      conversation_id TEXT REFERENCES conversations(id) ON DELETE SET NULL,
      original_name TEXT NOT NULL,
      stored_name TEXT NOT NULL,
      mime_type TEXT NOT NULL,
      size_bytes INTEGER NOT NULL,
      created_at TEXT NOT NULL
    );
  `);

  await ensureOwnerUser(db);
  dbInstance = db;
  return db;
}

async function ensureOwnerUser(db) {
  const existing = await db.execute(`SELECT id FROM users WHERE role = 'owner' LIMIT 1`);
  if (existing.rows.length > 0) return existing.rows[0];

  const now = new Date().toISOString();
  const id = 'owner-1';
  const placeholderPass = hashPassword(env.ownerPin || 'riwo-local-owner-key');

  await db.batch([
    {
      sql: `INSERT INTO users (id, email, name, password_hash, role, created_at) VALUES (?, ?, ?, ?, 'owner', ?)`,
      args: [id, env.ownerEmail, env.ownerName, placeholderPass, now]
    },
    {
      sql: `INSERT INTO user_settings (user_id, language, assistant_name, personality, custom_instructions, auto_memory, thinking_level, updated_at) VALUES (?, 'fa', 'RIWO AI', 'strategic', '', 1, 'LOW', ?)`,
      args: [id, now]
    }
  ], 'write');

  return { id };
}

export async function getDb() {
  if (!dbInstance) return initDatabase();
  return dbInstance;
}
