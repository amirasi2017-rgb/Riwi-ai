import express from 'express';
import { env } from '../config/env.js';
import { requireAuth } from '../middleware/authMiddleware.js';
import { runAgentTurn } from '../services/agentOrchestrator.js';

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

export function createChatRoutes(repos) {
  const router = express.Router();
  router.use(requireAuth);

  router.get('/conversations', wrap(async (req, res) => res.json({ conversations: await repos.conversations.list(req.user.id) })));

  router.post('/conversations', wrap(async (req, res) => {
    const settings = await repos.settings.get(req.user.id);
    const defaultTitle = settings.language === 'en' ? 'New Chat' : 'گفتگوی جدید';
    res.status(201).json({ conversation: await repos.conversations.create(req.user.id, req.body?.title || defaultTitle) });
  }));

  router.patch('/conversations/:id', wrap(async (req, res) => {
    const updated = await repos.conversations.rename(req.user.id, req.params.id, req.body?.title || '');
    if (!updated) return res.status(404).json({ error: 'Conversation not found' });
    res.json({ conversation: updated });
  }));

  router.delete('/conversations/:id', wrap(async (req, res) => {
    if (!(await repos.conversations.delete(req.user.id, req.params.id))) return res.status(404).json({ error: 'Not found' });
    res.json({ ok: true });
  }));

  router.get('/conversations/:id/messages', wrap(async (req, res) => {
    const conv = await repos.conversations.get(req.user.id, req.params.id);
    if (!conv) return res.status(404).json({ error: 'Conversation not found' });
    res.json({
      conversation: conv,
      messages: await repos.messages.listByConversation(req.user.id, conv.id),
      approvals: await repos.approvals.listByConversation(req.user.id, conv.id)
    });
  }));

  router.post('/chat/stream', async (req, res) => {
    const { conversationId, message, attachmentIds = [] } = req.body || {};
    if (!message || !String(message).trim()) return res.status(400).json({ error: 'Message required' });

    let conversation = conversationId ? await repos.conversations.get(req.user.id, conversationId) : null;
    if (!conversation) {
      const settings = await repos.settings.get(req.user.id);
      conversation = await repos.conversations.create(req.user.id, settings.language === 'en' ? 'New Chat' : 'گفتگوی جدید');
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    if (typeof res.flushHeaders === 'function') res.flushHeaders();

    const sendEvent = (event, data) => {
      if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };

    sendEvent('conversation', conversation);

    if (!env.geminiApiKey) {
      const settings = await repos.settings.get(req.user.id);
      const userMsg = await repos.messages.create({
        conversationId: conversation.id, userId: req.user.id, role: 'user',
        content: String(message).trim(), attachmentIds
      });
      sendEvent('user_message', userMsg);
      const errMsg = await repos.messages.create({
        conversationId: conversation.id, userId: req.user.id, role: 'assistant',
        content: settings.language === 'en'
          ? 'GEMINI_API_KEY is missing in .env.'
          : 'کلید GEMINI_API_KEY در تنظیمات سرور وارد نشده است.'
      });
      sendEvent('assistant_message', errMsg);
      sendEvent('done', { messageId: errMsg.id });
      return res.end();
    }

    try {
      const settings = await repos.settings.get(req.user.id);
      const attachments = await repos.attachments.getMany(req.user.id, attachmentIds);
      await runAgentTurn({ repos, user: req.user, conversation, userText: String(message).trim(), attachments, settings, emit: sendEvent });
    } catch (err) {
      console.error('[RIWO AGENT ERROR]', err);
      sendEvent('error', { error: err.message || 'AI execution failed' });
    } finally {
      if (!res.writableEnded) res.end();
    }
  });

  return router;
}
