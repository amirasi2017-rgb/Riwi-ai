import { Type } from '@google/genai';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../config/env.js';
import { evaluateMathExpression } from './safeMath.js';
import { analyzeDataset } from './dataAnalyzer.js';
import { runGroundedWebSearch } from './geminiService.js';
import { generateImage } from './imageService.js';

export const APPROVAL_REQUIRED_TOOLS = new Set(['request_sensitive_action', 'delete_memory']);

export const TOOL_DECLARATIONS = [
  {
    name: 'generate_image',
    description: 'Generate a safe, high-quality AI image (art, portraits, logos, scenes, products). Translate requests into a rich, vivid English prompt specifying subject, lighting, composition, camera lens, and style. NEVER generate sexually explicit or NSFW images.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        prompt: { type: Type.STRING, description: 'Detailed English image prompt' },
        steps: { type: Type.INTEGER, description: 'Optional 1 to 8 steps (default 6 for sharper quality)' }
      },
      required: ['prompt']
    }
  },
  {
    name: 'create_execution_plan',
    description: 'Create a visible multi-step execution plan in the RIWO Task Dashboard before working on a complex goal.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        title: { type: Type.STRING },
        goal: { type: Type.STRING },
        steps: { type: Type.ARRAY, items: { type: Type.STRING } }
      },
      required: ['title', 'goal', 'steps']
    }
  },
  {
    name: 'update_task_step',
    description: 'Update status and summary of a step in an active execution plan.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        task_id: { type: Type.STRING },
        step_index: { type: Type.INTEGER },
        status: { type: Type.STRING },
        result_summary: { type: Type.STRING },
        tool_name: { type: Type.STRING }
      },
      required: ['task_id', 'step_index', 'status', 'result_summary']
    }
  },
  {
    name: 'web_search',
    description: 'Search the live web and return verified source URLs.',
    parameters: {
      type: Type.OBJECT,
      properties: { query: { type: Type.STRING } },
      required: ['query']
    }
  },
  {
    name: 'calculate',
    description: 'Evaluate math expressions safely (+, -, *, /, %, ^, sqrt, sin, cos, log, etc.).',
    parameters: {
      type: Type.OBJECT,
      properties: { expression: { type: Type.STRING } },
      required: ['expression']
    }
  },
  {
    name: 'analyze_structured_data',
    description: 'Analyze CSV or JSON data (inline or attachment_id) for summary stats, aggregation, or top rows.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        attachment_id: { type: Type.STRING },
        raw_data: { type: Type.STRING },
        format: { type: Type.STRING },
        operation: { type: Type.STRING },
        column: { type: Type.STRING },
        group_by: { type: Type.STRING },
        limit: { type: Type.INTEGER }
      },
      required: ['operation']
    }
  },
  {
    name: 'read_attachment',
    description: 'Read text content of an uploaded text/markdown/CSV/JSON attachment.',
    parameters: {
      type: Type.OBJECT,
      properties: { attachment_id: { type: Type.STRING } },
      required: ['attachment_id']
    }
  },
  {
    name: 'save_memory',
    description: 'Save a long-term fact or preference about the user to persistent memory.',
    parameters: {
      type: Type.OBJECT,
      properties: { content: { type: Type.STRING }, category: { type: Type.STRING } },
      required: ['content']
    }
  },
  {
    name: 'list_memories',
    description: 'List saved persistent memories.',
    parameters: { type: Type.OBJECT, properties: {} }
  },
  {
    name: 'delete_memory',
    description: 'Delete a saved memory by ID (requires user approval).',
    parameters: {
      type: Type.OBJECT,
      properties: { memory_id: { type: Type.STRING }, reason: { type: Type.STRING } },
      required: ['memory_id', 'reason']
    }
  },
  {
    name: 'request_sensitive_action',
    description: 'Request user approval BEFORE sending messages, spending money, deleting data, publishing content, or irreversible actions.',
    parameters: {
      type: Type.OBJECT,
      properties: {
        action_type: { type: Type.STRING },
        title: { type: Type.STRING },
        description: { type: Type.STRING },
        recipient_or_target: { type: Type.STRING },
        content_preview: { type: Type.STRING }
      },
      required: ['action_type', 'title', 'description']
    }
  }
];

export async function executeSafeTool({ name, args, repos, userId, conversationId, activeTaskId, searchRunner = runGroundedWebSearch }) {
  switch (name) {
    case 'create_execution_plan': {
      const task = await repos.tasks.createWithSteps(userId, {
        conversationId, title: args.title || 'Autonomous Task', goal: args.goal || args.title || '',
        steps: Array.isArray(args.steps) ? args.steps : [], status: 'running'
      });
      return { ok: true, task };
    }
    case 'update_task_step': {
      const targetTaskId = args.task_id || activeTaskId;
      if (!targetTaskId) return { ok: false, error: 'No active task_id' };
      const status = ['pending', 'running', 'completed', 'failed'].includes(args.status) ? args.status : 'running';
      const updated = await repos.tasks.updateStep(userId, targetTaskId, Number(args.step_index), {
        status, resultSummary: args.result_summary || '', toolName: args.tool_name
      });
      if (!updated) return { ok: false, error: 'Task not found' };
      const allDone = updated.steps.length > 0 && updated.steps.every((s) => s.status === 'completed');
      const anyFailed = updated.steps.some((s) => s.status === 'failed');
      if (anyFailed) await repos.tasks.updateStatus(userId, targetTaskId, 'failed', args.result_summary || '');
      else if (allDone) await repos.tasks.updateStatus(userId, targetTaskId, 'completed', args.result_summary || '');
      return { ok: true, task: await repos.tasks.get(userId, targetTaskId) };
    }
    case 'web_search':
      return searchRunner(args.query);
    case 'generate_image':
      return generateImage({ prompt: args.prompt, steps: args.steps });
    case 'calculate':
      try { return { ok: true, expression: args.expression, result: evaluateMathExpression(args.expression) }; }
      catch (err) { return { ok: false, expression: args.expression, error: err.message }; }
    case 'read_attachment': {
      const att = await repos.attachments.get(userId, args.attachment_id);
      if (!att) return { ok: false, error: 'Attachment not found' };
      if (att.mime_type.startsWith('image/') || att.mime_type === 'application/pdf') {
        return { ok: true, info: `Binary attachment (${att.mime_type}) already in context.` };
      }
      const raw = await fs.readFile(path.join(env.uploadDir, att.stored_name), 'utf8');
      return { ok: true, originalName: att.original_name, content: raw.slice(0, 80000) };
    }
    case 'analyze_structured_data':
      try {
        let rawText = args.raw_data || '';
        if (args.attachment_id) {
          const att = await repos.attachments.get(userId, args.attachment_id);
          if (!att) return { ok: false, error: 'Attachment not found' };
          rawText = await fs.readFile(path.join(env.uploadDir, att.stored_name), 'utf8');
        }
        return analyzeDataset({
          rawText, format: args.format || 'auto', operation: args.operation || 'summary',
          column: args.column || '', groupBy: args.group_by || '', limit: args.limit || 10
        });
      } catch (err) { return { ok: false, error: err.message }; }
    case 'save_memory':
      return { ok: true, memory: await repos.memories.create(userId, { content: args.content, category: args.category || 'general', source: 'assistant' }) };
    case 'list_memories':
      return { ok: true, memories: await repos.memories.list(userId) };
    default:
      return { ok: false, error: `Unknown tool "${name}"` };
  }
}

export async function executeApprovedAction({ approval, repos, userId }) {
  if (approval.tool_name === 'delete_memory') {
    const deleted = await repos.memories.delete(userId, approval.payload?.memory_id);
    return deleted ? { ok: true, message: 'Memory deleted.' } : { ok: false, message: 'Memory not found.' };
  }
  const actionType = approval.payload?.action_type || approval.action_type;
  if (actionType === 'delete_data' && approval.payload?.target_conversation_id) {
    const deleted = await repos.conversations.delete(userId, approval.payload.target_conversation_id);
    return deleted ? { ok: true, message: 'Conversation deleted.' } : { ok: false, message: 'Not found.' };
  }
  if (env.actionWebhookUrl) {
    try {
      const res = await fetch(env.actionWebhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ approvalId: approval.id, userId, actionType, title: approval.title, payload: approval.payload })
      });
      if (!res.ok) return { ok: false, message: `Webhook HTTP ${res.status}. Action did NOT succeed.` };
      return { ok: true, message: `External action (${actionType}) executed via webhook.` };
    } catch (err) {
      return { ok: false, message: `Webhook failed: ${err.message}` };
    }
  }
  return {
    ok: false,
    notConfigured: true,
    message: `Approved "${approval.title}", but no external ${actionType} webhook is configured in .env. Message/action was NOT sent externally.`
  };
}
