const cronScheduler = require('../utils/cronScheduler');
const { runNightlyMaintenance } = require('../services/maintenanceService');
const { env } = require('../config/env');

let activeCronTask = null;

function startNightlyCron() {
  if (activeCronTask) {
    return activeCronTask;
  }

  const expr = env.NIGHTLY_CRON_SCHEDULE || '59 23 * * *';
  activeCronTask = cronScheduler.schedule(
    expr,
    async () => {
      try {
        const summary = await runNightlyMaintenance({
          triggeredBy: 'SYSTEM_CRON',
        });
        console.info('[NightlyCron] Completed:', summary);
      } catch (err) {
        console.error('[NightlyCron] Failed:', err);
      }
    },
    { timezone: env.TIMEZONE }
  );

  return activeCronTask;
}

function stopNightlyCron() {
  if (activeCronTask) {
    activeCronTask.stop();
    activeCronTask = null;
  }
}

module.exports = {
  startNightlyCron,
  stopNightlyCron,
};
