import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeDataset } from '../src/services/dataAnalyzer.js';

test('summarizes CSV numeric and categorical columns', () => {
  const res = analyzeDataset({ rawText: 'region,revenue\nNorth,1200\nSouth,800\nNorth,1800', operation: 'summary' });
  assert.equal(res.ok, true);
  assert.equal(res.columnStats.revenue.sum, 3800);
  assert.equal(res.columnStats.revenue.median, 1200);
});
