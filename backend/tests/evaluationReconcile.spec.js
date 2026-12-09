'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const pgPath = path.resolve(__dirname, '../config/pg.js');
const s3Path = path.resolve(__dirname, '../utils/s3.js');

require.cache[pgPath] = {
  id: pgPath,
  filename: pgPath,
  loaded: true,
  exports: { query: async () => ({ rows: [] }) },
};
require.cache[s3Path] = {
  id: s3Path,
  filename: s3Path,
  loaded: true,
  exports: { presignS3Url: async (url) => url },
};

process.env.OPENAI_API_KEY ||= 'test-key';

const { reconcileEvaluationRow } = require('../controllers/evaluation.controller');

test('heals <50% scored React evaluation previously saved as failed and strips prefix', async () => {
  const row = {
    id: 'res-1',
    status: 'failed',
    marks: 25,
    feedback: {
      summary: 'Evaluation Failed: Hardcoded JSX; plus reformat your JSX onto multiple lines.',
      breakdown: [
        { item: 'Project setup', awarded: 15, max: 15 },
        { item: 'App.jsx cleanup', awarded: 10, max: 10 },
        { item: 'JavaScript variables', awarded: 0, max: 75 },
      ],
    },
    submission_link: 'https://github.com/student/repo',
    submission_file_url: null,
  };

  const out = await reconcileEvaluationRow(row, async (u) => u);
  assert.equal(out.status, 'completed');
  assert.equal(out.marks, 25);
  assert.equal(out.feedback.summary, 'Hardcoded JSX; plus reformat your JSX onto multiple lines.');
});

test('keeps genuine 0-mark completed evaluation as completed so 0 score remains visible', async () => {
  const row = {
    id: 'res-2',
    status: 'completed',
    marks: 0,
    feedback: {
      summary: 'Required variables were not implemented.',
      breakdown: [{ item: 'Variables', awarded: 0, max: 100 }],
    },
    submission_link: null,
    submission_file_url: null,
  };

  const out = await reconcileEvaluationRow(row, async (u) => u);
  assert.equal(out.status, 'completed');
  assert.equal(out.marks, 0);
});

test('marks 0-mark private/permission-denied submission as failed', async () => {
  const row = {
    id: 'res-3',
    status: 'completed',
    marks: 0,
    feedback: {
      summary: 'Repository is private or restricted; access denied.',
      breakdown: [],
    },
    submission_link: 'https://github.com/student/private-repo',
    submission_file_url: null,
  };

  const out = await reconcileEvaluationRow(row, async (u) => u);
  assert.equal(out.status, 'failed');
  assert.equal(out.marks, 0);
});
