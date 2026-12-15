import test from 'node:test';
import assert from 'node:assert/strict';
import { initDatabase } from '../src/db/database.js';
import { createRepositories } from '../src/db/repositories.js';
import { hashPassword } from '../src/services/authService.js';
import { runAgentTurn, resumeAfterApproval } from '../src/services/agentOrchestrator.js';

test('multi-user data isolation', async () => {
  const db = await initDatabase(':memory:');
  const repos = createRepositories(db);
  const owner = await repos.users.getOwner();
  const user2 = await repos.users.create({ email: 'u2@test.com', name: 'U2', passwordHash: hashPassword('123456') });
  const mem = await repos.memories.create(owner.id, { content: 'Owner secret' });
  assert.equal((await repos.memories.list(user2.id)).length, 0);
  assert.equal(await repos.memories.delete(user2.id, mem.id), false);
});

test('autonomous agent plans, pauses for approval, and resumes honestly', async () => {
  const db = await initDatabase(':memory:');
  const repos = createRepositories(db);
  const owner = await repos.users.getOwner();
  const conv = await repos.conversations.create(owner.id, 'Test');
  let step = 0;
  const mockAi = async () => {
    step++;
    if (step === 1) return {
      candidates: [{ content: { role: 'model', parts: [] } }],
      functionCalls: [
        { name: 'create_execution_plan', args: { title: 'Budget', goal: 'Compute and notify', steps: ['Calc', 'Send'] } },
        { name: 'calculate', args: { expression: '500 * 1.2' } }
      ]
    };
    if (step === 2) return {
      candidates: [{ content: { role: 'model', parts: [] } }],
      functionCalls: [{ name: 'request_sensitive_action', args: { action_type: 'send_message', title: 'Send Email', description: 'Send 600' } }]
    };
    return { text: 'Calculated 600. Message NOT sent externally.', functionCalls: [] };
  };
  const turn = await runAgentTurn({ repos, user: owner, conversation: conv, userText: 'Calc and email', settings: await repos.settings.get(owner.id), aiGenerator: mockAi });
  assert.equal(turn.status, 'awaiting_approval');
  const resumed = await resumeAfterApproval({ repos, user: owner, approval: turn.approval, decision: 'approve', aiGenerator: mockAi });
  assert.equal(resumed.executionResult.ok, false);
  assert.ok(resumed.message.content.includes('NOT sent'));
});
