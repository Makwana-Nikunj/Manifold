import type { FastifyInstance } from 'fastify';
import { authenticateAdminSession, verifyAdminOrigin } from '../../middleware/admin-auth.js';
import { adminAuthRoutes } from './auth.js';
import { adminComboRoutes } from './combos.js';
import { adminKeyRoutes } from './keys.js';
import { adminModelRoutes } from './models.js';
import { adminOAuthRoutes } from './oauth.js';
import { adminProviderRoutes } from './providers.js';
import { adminSettingRoutes } from './settings.js';
import { adminUsageRoutes } from './usage.js';

export async function adminRoutes(fastify: FastifyInstance) {
  // 1. Authentication routes (public login, session logout, session me)
  await fastify.register(adminAuthRoutes);

  // 2. Protected admin API routes (§6.10, §6.12, Rule R-10)
  // Guaranteed protection: Every route registered in this scope enforces:
  // - Valid signed admin session cookie
  // - CSRF Origin header check for state-changing methods (POST, PUT, PATCH, DELETE)
  await fastify.register(async (protectedAdmin) => {
    protectedAdmin.addHook('preHandler', authenticateAdminSession);
    protectedAdmin.addHook('preHandler', verifyAdminOrigin);

    await protectedAdmin.register(adminProviderRoutes);
    await protectedAdmin.register(adminOAuthRoutes);
    await protectedAdmin.register(adminModelRoutes);
    await protectedAdmin.register(adminComboRoutes);
    await protectedAdmin.register(adminKeyRoutes);
    await protectedAdmin.register(adminUsageRoutes);
    await protectedAdmin.register(adminSettingRoutes);
  });
}
