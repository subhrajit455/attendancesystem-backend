const Admin = require('../models/Admin');
const Settings = require('../models/Settings');
const { connectDB, disconnectDB } = require('../config/db');
const { env } = require('../config/env');
const { hashPassword } = require('../utils/password');

async function ensureSeedAdminAndSettings() {
  const username = env.DEFAULT_ADMIN_USERNAME.trim().toLowerCase();
  let admin = await Admin.findOne({ username });

  if (!admin) {
    const passwordHash = await hashPassword(env.DEFAULT_ADMIN_PASSWORD);
    admin = await Admin.create({
      username,
      name: env.DEFAULT_ADMIN_NAME,
      passwordHash,
      role: 'super_admin',
    });
  }

  await Settings.findOneAndUpdate(
    { key: 'global' },
    { $setOnInsert: { key: 'global', timezone: env.TIMEZONE } },
    { upsert: true, new: true }
  );

  return admin;
}

if (require.main === module) {
  (async () => {
    try {
      await connectDB();
      const admin = await ensureSeedAdminAndSettings();
      console.log(`Seeded default admin: ${admin.username}`);
      await disconnectDB();
      process.exit(0);
    } catch (err) {
      console.error('Seed failed:', err);
      process.exit(1);
    }
  })();
}

module.exports = { ensureSeedAdminAndSettings };
