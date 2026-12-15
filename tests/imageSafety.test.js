import test from 'node:test';
import assert from 'node:assert/strict';
import { generateImage, isPromptSafe } from '../src/services/imageService.js';

test('blocks explicit NSFW prompts locally before API call', async () => {
  assert.equal(isPromptSafe('nsfw nude portrait'), false);
  assert.equal(isPromptSafe('تصویر برهنه'), false);
  const res = await generateImage({ prompt: 'explicit nsfw nude photo' });
  assert.equal(res.ok, false);
  assert.equal(res.blocked, true);
});

test('allows safe artistic and portrait prompts', () => {
  assert.equal(isPromptSafe('A cinematic golden lion in dark mist, studio lighting, 85mm lens'), true);
  assert.equal(isPromptSafe('طراحی لوگوی مینیمال طلایی و مشکی'), true);
});
