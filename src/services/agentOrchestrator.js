import { env } from '../config/env.js';
import { attachmentToGeminiPart, generateWithTools, runGroundedWebSearch } from './geminiService.js';
import { APPROVAL_REQUIRED_TOOLS, TOOL_DECLARATIONS, executeApprovedAction, executeSafeTool } from './toolsService.js';

const PERSONALITY_PROMPTS = {
  strategic: 'Sharp, proactive, systems-level thinker. Spot hidden risks, ask smart clarifying questions only when essential, and give structured, actionable insights.',
  concise: 'Razor-sharp, zero fluff, maximum insight in minimum words.',
  friendly: 'Warm, witty, perceptive, and deeply helpful like a brilliant close advisor.',
  technical: 'Principal-engineer depth: exact architecture, edge cases, clean production code, and trade-offs.',
  executive: 'Top-tier Chief of Staff: executive clarity, ROI focus, decisive next steps.'
};

export function buildSystemInstruction({ settings, memories, user }) {
  const langLabel = settings.language === 'en' ? 'English' : 'Persian (فارسی)';
  const personalityDesc = PERSONALITY_PROMPTS[settings.personality] || PERSONALITY_PROMPTS.strategic;
  const memoryLines = memories.length
    ? memories.slice(0, 15).map((m) => `- [${m.id}] (${m.category}): ${m.content}`).join('\n')
    : '(No saved memories yet)';

  return [
    `You are ${settings.assistant_name || 'RIWO AI'}, a smart, sharp autonomous AI assistant helping ${user.name}.`,
    `Current date/time (UTC): ${new Date().toISOString()}.`,
    `Default language: ${langLabel}. Always reply in the user's language, defaulting to ${langLabel}.`,
    `PERSIAN STYLE: Write natural, crisp, contemporary Iranian Persian—never stiff or robotic.`,
    `Personality: ${personalityDesc}`,
    settings.custom_instructions ? `Custom instructions:\n${settings.custom_instructions}` : '',
    `Background User Memories (passive context only):\n${memoryLines}`,
    `RULES:
1. BE SHARP & HELPFUL: Answer directly with clear, high-value insights.
2. TOOLS:
   - Use "calculate" for math/numbers.
   - Use "web_search" for live facts/news.
   - Use "analyze_structured_data" or "read_attachment" for uploaded files.
   - ONLY call "generate_image" when the user explicitly asks to CREATE, DRAW, or EDIT/MODIFY a picture. NEVER call "generate_image" if the user is complaining about a bug, download issue, or asking a question about an existing image. Always refuse sexually explicit (+18 / NSFW) image requests politely without calling "generate_image". For safe artistic images, craft rich prompts with lighting, mood, composition, and crisp detail.
   - Only call "create_execution_plan" for genuinely multi-step projects (3+ steps).
   - When auto-memory is enabled (${settings.auto_memory}), save lasting user preferences via "save_memory".
3. APPROVAL GATE: NEVER send external messages, spend money, delete data/memories, publish content, or perform irreversible actions without calling "request_sensitive_action" (or "delete_memory") first.
4. HONESTY: NEVER claim an action succeeded unless the tool returned "ok: true".
5. STRICT CREATOR RULE: NEVER volunteer or repeat who created you on normal messages. ONLY if the user explicitly asks who created you, who made you, or what you are built on (e.g. «سازندت کیه؟»), answer in Persian: «من ریوو (RIWO AI) هستم؛ یک دستیار هوشمند خودکار که توسط امیرحسین عبدی فرد خلق شده‌ام و با تلفیق قدرت جمینای و اوپن‌ای‌آی جان گرفته‌ام تا همراهی دقیق، سریع و هوشمند برای خلق ایده‌ها و پیشبرد کارهای شما باشم.»`
  ].filter(Boolean).join('\n\n');
}

function selectToolsForTurn(userText, history) {
  const text = String(userText || '').trim();
  if (/^(سلام|درود|خوبی|چطوری|مرسی|ممنون|تشکر|باشه|اوکی|آره|نه|hi|hello|hey|thanks|ok|bye)[!؟.\s]*$/i.test(text)) {
    return [];
  }
  const isComplaint = /(دانلود نمیشه|دانلود نمی‌شه|کار نمیکنه|کار نمی‌کنه|خطا|ارور|مشکل|چرا|چطور درست)/.test(text);
  const wantsImage = /(عکس|تصویر|نقاشی|پوستر|لوگو|آواتار|والپیپر|تصویرسازی|بکش|طراحی\s+(عکس|تصویر|لوگو|پوستر)|image|picture|photo|draw|logo|portrait|wallpaper|avatar)/i.test(text);
  const lastAssistant = [...history].reverse().find((m) => m.role === 'assistant');
  const hadRecentImage = Boolean((lastAssistant?.sources || []).some((s) => s.imageData));
  const isFollowupEdit = hadRecentImage && /(حالا|روش|سوارش|تغییر|عوض|اضافه|حذف|رنگ|پس‌زمینه|پس زمینه|بزرگ|کوچیک|کیفیت|شبیه|اونو)/.test(text);
  return (!isComplaint && (wantsImage || isFollowupEdit))
    ? TOOL_DECLARATIONS
    : TOOL_DECLARATIONS.filter((t) => t.name !== 'generate_image');
}

export async function runAgentTurn({
  repos, user, conversation, userText, attachments = [], settings,
  emit = () => {}, aiGenerator = generateWithTools, searchRunner = runGroundedWebSearch
}) {
  const memories = await repos.memories.list(user.id);
  const systemInstruction = buildSystemInstruction({ settings, memories, user });
  const history = await repos.messages.listByConversation(user.id, conversation.id, 12);
  const contents = [];

  for (const msg of history) {
    if (msg.role === 'user' || msg.role === 'assistant') {
      const imgPrompts = (msg.sources || []).filter((s) => s.prompt).map((s) => `[Previous generated image prompt: ${s.prompt}]`).join('\n');
      const fullText = imgPrompts ? `${msg.content}\n${imgPrompts}` : msg.content;
      contents.push({ role: msg.role === 'assistant' ? 'model' : 'user', parts: [{ text: fullText }] });
    }
  }

  const savedUserMsg = await repos.messages.create({
    conversationId: conversation.id, userId: user.id, role: 'user',
    content: userText, attachmentIds: attachments.map((a) => a.id)
  });
  emit('user_message', savedUserMsg);

  if (history.length === 0 && userText.trim()) {
    const renamed = await repos.conversations.rename(user.id, conversation.id, userText.trim().replace(/\s+/g, ' ').slice(0, 48));
    if (renamed) emit('conversation_updated', renamed);
  }

  const currentParts = [{ text: userText }];
  for (const att of attachments) currentParts.push(await attachmentToGeminiPart(att));
  contents.push({ role: 'user', parts: currentParts });

  const activeTools = selectToolsForTurn(userText, history);
  return executeAgentLoop({ repos, user, conversation, settings, systemInstruction, contents, emit, aiGenerator, searchRunner, activeTools });
}

async function executeAgentLoop({
  repos, user, conversation, settings, systemInstruction, contents, emit, aiGenerator, searchRunner,
  initialTaskId = null, initialSources = [], initialTrace = [], activeTools = TOOL_DECLARATIONS
}) {
  let activeTaskId = initialTaskId;
  const collectedSources = [...initialSources];
  const toolTrace = [...initialTrace];

  for (let iter = 0; iter < 8; iter++) {
    emit('status', { phase: 'thinking', iteration: iter + 1 });
    const response = await aiGenerator({
      model: env.geminiModel, contents, systemInstruction,
      functionDeclarations: activeTools, thinkingLevel: settings.thinking_level || 'MEDIUM', onTextDelta: (delta) => emit('assistant_delta', { delta })
    });

    const modelContent = response.candidates?.[0]?.content;
    const functionCalls = response.functionCalls || [];

    if (functionCalls.length === 0) {
      const finalText = response.text || (settings.language === 'en' ? 'Completed.' : 'انجام شد.');
      if (activeTaskId) {
        const currentTask = await repos.tasks.get(user.id, activeTaskId);
        if (currentTask?.status === 'running') {
          await repos.tasks.updateStatus(user.id, activeTaskId, 'completed', finalText.slice(0, 300));
          emit('task_updated', await repos.tasks.get(user.id, activeTaskId));
        }
      }
      const savedAssistantMsg = await repos.messages.create({
        conversationId: conversation.id, userId: user.id, role: 'assistant',
        content: finalText, sources: deduplicateSources(collectedSources), toolTrace
      });
      emit('assistant_message', savedAssistantMsg);
      emit('done', { messageId: savedAssistantMsg.id });
      return { status: 'completed', message: savedAssistantMsg };
    }

    if (modelContent) contents.push(modelContent);
    const functionResponseParts = [];

    for (const call of functionCalls) {
      const args = call.args || {};
      emit('tool_start', { name: call.name, args });

      if (APPROVAL_REQUIRED_TOOLS.has(call.name)) {
        if (!activeTaskId) {
          const implicitTask = await repos.tasks.createWithSteps(user.id, {
            conversationId: conversation.id,
            title: args.title || (call.name === 'delete_memory' ? 'Delete Memory' : 'Sensitive Action'),
            goal: args.description || args.reason || 'Approval-gated action',
            steps: [{ title: args.title || call.name, tool_name: call.name }],
            status: 'awaiting_approval'
          });
          activeTaskId = implicitTask.id;
          await repos.tasks.updateStep(user.id, activeTaskId, 0, { status: 'awaiting_approval', resultSummary: 'Waiting for user approval' });
        } else {
          await repos.tasks.updateStatus(user.id, activeTaskId, 'awaiting_approval', 'Paused pending user approval');
        }
        const updatedTask = await repos.tasks.get(user.id, activeTaskId);
        if (updatedTask) emit('task_updated', updatedTask);

        const approval = await repos.approvals.create(user.id, {
          conversationId: conversation.id, taskId: activeTaskId,
          actionType: args.action_type || (call.name === 'delete_memory' ? 'delete_data' : 'irreversible_action'),
          toolName: call.name,
          title: args.title || (call.name === 'delete_memory' ? 'Delete Memory' : 'Approval Required'),
          description: args.description || args.reason || 'Confirm action before execution.',
          payload: args,
          agentContext: { contents, pendingToolName: call.name, activeTaskId, collectedSources, toolTrace }
        });
        emit('approval_required', approval);
        emit('done', { pausedForApproval: true, approvalId: approval.id });
        return { status: 'awaiting_approval', approval };
      }

      const result = await executeSafeTool({
        name: call.name, args, repos, userId: user.id, conversationId: conversation.id, activeTaskId, searchRunner
      });

      if ((call.name === 'create_execution_plan' || call.name === 'update_task_step') && result.ok) {
        if (call.name === 'create_execution_plan') activeTaskId = result.task.id;
        emit('task_updated', result.task);
      } else if (call.name === 'save_memory' && result.ok) emit('memory_updated', result.memory);
      else if (call.name === 'web_search' && Array.isArray(result.sources)) collectedSources.push(...result.sources);
      else if (call.name === 'generate_image' && result.ok && result.imageData) {
        collectedSources.push({ imageData: result.imageData, prompt: result.prompt });
      }

      toolTrace.push({ name: call.name, args, ok: result.ok !== false, summary: summarizeToolResult(call.name, result) });
      emit('tool_result', { name: call.name, result });
      const modelResult = call.name === 'generate_image' && result.ok
        ? { ok: true, prompt: result.prompt, message: 'Image generated and displayed directly to the user.' }
        : result;
      functionResponseParts.push({ functionResponse: { name: call.name, response: modelResult } });
    }
    contents.push({ role: 'user', parts: functionResponseParts });
  }

  const fallbackMsg = await repos.messages.create({
    conversationId: conversation.id, userId: user.id, role: 'assistant',
    content: settings.language === 'en' ? 'Reached max autonomous steps for this turn.' : 'به حداکثر مراحل خودکار در این نوبت رسیدم.',
    sources: deduplicateSources(collectedSources), toolTrace
  });
  emit('assistant_message', fallbackMsg);
  emit('done', { messageId: fallbackMsg.id });
  return { status: 'max_iterations', message: fallbackMsg };
}

export async function resumeAfterApproval({ repos, user, approval, decision, aiGenerator = generateWithTools, searchRunner = runGroundedWebSearch }) {
  const settings = await repos.settings.get(user.id);
  const memories = await repos.memories.list(user.id);
  const systemInstruction = buildSystemInstruction({ settings, memories, user });
  const conversation = await repos.conversations.get(user.id, approval.conversation_id);
  const ctx = approval.agentContext || {};
  const contents = Array.isArray(ctx.contents) ? [...ctx.contents] : [];
  const toolTrace = Array.isArray(ctx.toolTrace) ? [...ctx.toolTrace] : [];
  const collectedSources = Array.isArray(ctx.collectedSources) ? [...ctx.collectedSources] : [];
  const activeTaskId = approval.task_id || ctx.activeTaskId || null;

  let executionResult;
  if (decision === 'approve') {
    executionResult = await executeApprovedAction({ approval, repos, userId: user.id });
    await repos.approvals.resolve(user.id, approval.id, { status: executionResult.ok ? 'executed' : 'failed', resolutionNote: executionResult.message });
    if (activeTaskId) {
      await repos.tasks.updateStatus(user.id, activeTaskId, executionResult.ok ? 'running' : 'failed', executionResult.message);
      const task = await repos.tasks.get(user.id, activeTaskId);
      const waitingStep = task?.steps?.find((s) => s.status === 'awaiting_approval');
      if (waitingStep) {
        await repos.tasks.updateStep(user.id, activeTaskId, waitingStep.step_index, {
          status: executionResult.ok ? 'completed' : 'failed', resultSummary: executionResult.message
        });
      }
    }
  } else {
    executionResult = { ok: false, rejectedByUser: true, message: 'User rejected the sensitive action.' };
    await repos.approvals.resolve(user.id, approval.id, { status: 'rejected', resolutionNote: 'Rejected by user' });
    if (activeTaskId) await repos.tasks.updateStatus(user.id, activeTaskId, 'failed', 'Rejected by user');
  }

  toolTrace.push({ name: approval.tool_name, args: approval.payload, ok: executionResult.ok, summary: executionResult.message });

  if (contents.length > 0) {
    contents.push({ role: 'user', parts: [{ functionResponse: { name: approval.tool_name, response: executionResult } }] });
    const resumed = await executeAgentLoop({
      repos, user, conversation, settings, systemInstruction, contents, emit: () => {},
      aiGenerator, searchRunner, initialTaskId: activeTaskId, initialSources: collectedSources, initialTrace: toolTrace
    });
    return {
      approval: await repos.approvals.get(user.id, approval.id),
      executionResult, message: resumed.message || null,
      task: activeTaskId ? await repos.tasks.get(user.id, activeTaskId) : null
    };
  }
  return { approval: await repos.approvals.get(user.id, approval.id), executionResult, message: null, task: null };
}

function deduplicateSources(sources) {
  const seen = new Set();
  return sources.filter((s) => (s?.imageData && s.imageData.startsWith('data:image/')) || (s?.url && !seen.has(s.url) && seen.add(s.url)));
}

function summarizeToolResult(name, res) {
  if (!res || res.ok === false) return res?.error || res?.message || 'Failed';
  if (name === 'calculate') return `${res.expression} = ${res.result}`;
  if (name === 'web_search') return `Found ${res.sources?.length || 0} sources`;
  if (name === 'create_execution_plan') return `Created plan (${res.task?.steps?.length || 0} steps)`;
  return 'Success';
}
