const { Queue } = require('bullmq');
const Redis = require('ioredis');
const crypto = require('crypto');

const REDIS_URL = process.env.REDIS_URL || 'redis://localhost:6379';
const MEET_QUEUE_NAME = 'meet-queue';

const redisConnection = new Redis(REDIS_URL, {
  family: 4,
  maxRetriesPerRequest: null,
  retryStrategy(times) {
    return Math.min(times * 50, 2000);
  },
});

redisConnection.on('error', (error) => {
  console.error('[meet-queue:redis] Connection error:', error.message);
});

const meetQueue = new Queue(MEET_QUEUE_NAME, {
  connection: redisConnection,
});

const ENQUEUE_TIMEOUT_MS = parseInt(process.env.MEET_ENQUEUE_TIMEOUT_MS || '1500', 10);

function waitForRedisReady(timeoutMs) {
  if (redisConnection.status === 'ready') return Promise.resolve(true);
  return new Promise((resolve) => {
    let settled = false;
    const finish = (ok) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      redisConnection.off('ready', onReady);
      resolve(ok);
    };
    const onReady = () => finish(true);
    const timer = setTimeout(() => finish(false), timeoutMs);
    redisConnection.once('ready', onReady);
  });
}

async function enqueueMeetJob(meetJob, options = {}) {
  const ready = await waitForRedisReady(ENQUEUE_TIMEOUT_MS);
  if (!ready) {
    console.warn(
      `[meet-queue] Redis unavailable (status=${redisConnection.status}); skipping immediate enqueue for meetJob=${meetJob.id} (${meetJob.operation}). Job remains in DB outbox.`,
    );
    return null;
  }

  return meetQueue.add(
    meetJob.operation,
    { meetJobId: meetJob.id },
    {
      jobId: `meet-${meetJob.id}-${crypto.randomUUID()}`,
      attempts: options.attempts || 3,
      backoff: options.backoff || { type: 'exponential', delay: 5000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
      delay: options.delay || 0,
    },
  );
}

module.exports = {
  MEET_QUEUE_NAME,
  meetQueue,
  enqueueMeetJob,
  redisConnection,
};
