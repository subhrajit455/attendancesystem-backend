let nativeNodeCron = null;
try {
  // Optional external dependency if installed
  nativeNodeCron = require('node-cron');
} catch {
  nativeNodeCron = null;
}

function parseField(fieldStr, min, max) {
  const allowed = new Set();
  const parts = String(fieldStr).trim().split(',');

  for (const part of parts) {
    const stepSplit = part.split('/');
    const rangePart = stepSplit[0];
    const step = stepSplit[1] ? Number(stepSplit[1]) : 1;
    if (!Number.isInteger(step) || step <= 0) {
      throw new Error(`Invalid cron step in "${part}"`);
    }

    let start = min;
    let end = max;

    if (rangePart !== '*') {
      if (rangePart.includes('-')) {
        const [s, e] = rangePart.split('-').map(Number);
        if (!Number.isInteger(s) || !Number.isInteger(e) || s < min || e > max || s > e) {
          throw new Error(`Invalid cron range "${part}"`);
        }
        start = s;
        end = e;
      } else {
        const val = Number(rangePart);
        if (!Number.isInteger(val) || val < min || val > max) {
          throw new Error(`Invalid cron value "${part}"`);
        }
        start = val;
        end = stepSplit[1] ? max : val;
      }
    }

    for (let v = start; v <= end; v += step) {
      allowed.add(v === 7 && max === 7 ? 0 : v);
    }
  }

  return allowed;
}

function parseCronExpression(expr) {
  const fields = String(expr).trim().split(/\s+/);
  if (fields.length !== 5) {
    throw new Error(`Expected 5-field cron expression, received "${expr}"`);
  }
  return {
    minute: parseField(fields[0], 0, 59),
    hour: parseField(fields[1], 0, 23),
    dayOfMonth: parseField(fields[2], 1, 31),
    month: parseField(fields[3], 1, 12),
    dayOfWeek: parseField(fields[4], 0, 7),
  };
}

function validate(expr) {
  if (nativeNodeCron && typeof nativeNodeCron.validate === 'function') {
    return nativeNodeCron.validate(expr);
  }
  try {
    parseCronExpression(expr);
    return true;
  } catch {
    return false;
  }
}

function matchesCron(expr, date = new Date()) {
  const parsed = parseCronExpression(expr);
  const d = date instanceof Date ? date : new Date(date);
  return (
    parsed.minute.has(d.getMinutes()) &&
    parsed.hour.has(d.getHours()) &&
    parsed.dayOfMonth.has(d.getDate()) &&
    parsed.month.has(d.getMonth() + 1) &&
    parsed.dayOfWeek.has(d.getDay())
  );
}

function schedule(expr, taskFn, options = {}) {
  if (nativeNodeCron && typeof nativeNodeCron.schedule === 'function') {
    return nativeNodeCron.schedule(expr, taskFn, options);
  }

  // Built-in standard 5-field cron scheduler
  parseCronExpression(expr);
  let timer = null;
  let running = false;
  let lastMinuteKey = null;

  const tick = () => {
    if (!running) return;
    const current = new Date();
    const minuteKey = `${current.getFullYear()}-${current.getMonth()}-${current.getDate()}-${current.getHours()}-${current.getMinutes()}`;
    if (minuteKey !== lastMinuteKey && matchesCron(expr, current)) {
      lastMinuteKey = minuteKey;
      Promise.resolve(taskFn(current)).catch((err) => {
        console.error('[CronScheduler] Task error:', err);
      });
    }
  };

  const task = {
    start() {
      if (running) return this;
      running = true;
      timer = setInterval(tick, 15000);
      if (typeof timer.unref === 'function') {
        timer.unref();
      }
      return this;
    },
    stop() {
      running = false;
      if (timer) {
        clearInterval(timer);
        timer = null;
      }
      return this;
    },
  };

  if (options.scheduled !== false) {
    task.start();
  }

  return task;
}

module.exports = {
  validate,
  matchesCron,
  schedule,
};
