import { Router, Request, Response, NextFunction } from 'express';
import { db } from './db';
import { listMaterialResearchStatus, summarizeResearch, researchToCsv } from './to-research';
import { users, materials, activities, projects, supplierCompanies, cityPriceFactors, constructionPhases, materialCategories, tools, laborCategories, companyAdvertisements, budgets, budgetItems, activityCompositions, priceSettings, userMaterialPrices, userActivities, userActivityCompositions, customActivities, customActivityCompositions, constructionNews, siteStats, phoneVerificationCodes } from '../shared/schema';
import { whatsappService } from './whatsapp-service';
import { resendService } from './resend-service';
import { eq, like, ilike, desc, asc, and, or, sql } from 'drizzle-orm';
import jwt, { JwtPayload } from 'jsonwebtoken';
import { storage as dbStorage } from './storage';
import { getPublicMaterialPrice } from './material-price';
import { handleWhatsappPriceIngest } from './ingest-whatsapp-price';
import { registerPlanRoutes, requirePro, requireProOrOwnBudget, optionalUser, freeMaterialIds } from './plans';
import { computePlan } from '../shared/plan';
import { getLatestExchangeRate, refreshExchangeRateSafe } from './exchange-rate';
import { registerSupplierGuideRoutes, setFeatured as setSupplierFeatured } from './supplier-guide';
import { registerSupplierCompanySelfRoutes } from './supplier-company-self';
import { registerCompanyClaimAdminRoutes } from './company-claim-wa';
import { registerCompanyLogoRoutes } from './company-logo';
import { registerSuggestedSuppliersRoutes } from './suggested-suppliers';
import { registerApuRoutes } from './apu-routes';
import { registerPrefabIntegrationRoutes } from './prefab-integration';
import { registerProjectTemplateRoutes } from './project-templates';
import { registerTransportRoutes, afterProjectSaved, stripTransportFields } from './transport';
import { computeActivityApu, saveBudgetItemPrice, clearBudgetItemSnapshot, recomputeBudgetTotal, liveUnitPricesForActivities, applyLiveUnitPrices } from './apu-live';
import { parseBudgetQuantity } from '../shared/quantity';
import { registerWaAuthRoutes } from './wa-auth/routes';
import { registerAnalyticsRoutes } from './analytics';
import { dbOtpStore, dbUserStore, dbSessionStore } from './wa-auth/db-stores';
import { listActivities, getMostUsedActivities, getActivityCatalogTree, listPhases } from './activities-catalog';

// Custom JWT payload interface
interface CustomJwtPayload extends JwtPayload {
  userId: number;
}

// Extended request interface for authentication
interface AuthRequest extends Request {
  user?: any;
}

// Middleware de autenticación

function getJwtSecret(): string {
  const secret = process.env.JWT_SECRET;
  if (!secret) {
    throw new Error('JWT_SECRET must be set');
  }
  return secret;
}

const requireAuth = async (req: AuthRequest, res: Response, next: NextFunction) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ message: "Token de autenticación requerido" });
    }

    const token = authHeader.substring(7);
    
    // Verificar token JWT
    let decoded: CustomJwtPayload;
    try {
      const secret = getJwtSecret();
      decoded = jwt.verify(token, secret) as CustomJwtPayload;
    } catch (error) {
      console.error("JWT verification error:", error);
      return res.status(401).json({ message: "Token inválido" });
    }

    // Buscar usuario
    const user = await db.select().from(users).where(eq(users.id, decoded.userId)).limit(1);
    
    if (user.length === 0) {
      return res.status(401).json({ message: "Usuario no encontrado" });
    }

    req.user = user[0];
    next();
  } catch (error) {
    console.error("Auth middleware error:", error);
    res.status(500).json({ message: "Error de autenticación" });
  }
};

export async function registerRoutes(app: any) {
  // Login por WhatsApp + dispositivos recordados. Va primero: instala el puente de sesión (cookie -> Bearer) en /api.
  const waAuth = registerWaAuthRoutes(app, { otp: dbOtpStore, users: dbUserStore, sessions: dbSessionStore });

  // WhatsApp ferretería price ingest (API key, no JWT) — register early
  app.post('/api/ingest/whatsapp-price', handleWhatsappPriceIngest);

  // Tipo de cambio oficial BCB (público)
  app.get('/api/exchange-rate', async (_req: any, res: any) => {
    try {
      let info = await getLatestExchangeRate();
      if (!info) {
        info = await refreshExchangeRateSafe('api-miss');
      }
      if (!info) {
        return res.status(503).json({
          error: 'Exchange rate unavailable',
          code: 'fx_unavailable',
        });
      }
      return res.json({
        rate: info.rate,
        date: info.date,
        source: info.source,
        fetchedAt: info.fetchedAt,
      });
    } catch (e) {
      console.error('GET /api/exchange-rate', e);
      return res.status(500).json({ error: 'Failed to read exchange rate' });
    }
  });
  registerSupplierGuideRoutes(app);
  registerSuggestedSuppliersRoutes(app);
  registerSupplierCompanySelfRoutes(app, requireAuth);
  registerCompanyLogoRoutes(app, requireAuth);

  const router = Router();
  // Usar la instancia de storage global

  // Test route to verify DB connection
  router.get('/test-db', async (req, res) => {
    try {
      const userCount = await db.select().from(users).limit(1);
      const materialCount = await db.select().from(materials).limit(1);
      const activityCount = await db.select().from(activities).limit(1);
      
      res.json({
        message: 'Database connection successful',
        tables: {
          users: userCount.length > 0 ? 'Connected' : 'Empty',
          materials: materialCount.length > 0 ? 'Connected' : 'Empty',
          activities: activityCount.length > 0 ? 'Connected' : 'Empty'
        }
      });
    } catch (error) {
      res.status(500).json({ 
        error: 'Database connection failed', 
        details: error instanceof Error ? error.message : 'Unknown error' 
      });
    }
  });

  // Test route to send email
  router.post('/test-email', async (req, res) => {
    console.log('📧 Test email endpoint called');
    try {
      const { to } = req.body;
      console.log('📧 Recipient:', to);
      
      if (!to) {
        return res.status(400).json({ message: "Email destino es requerido" });
      }

      console.log('📧 Importing email service...');
      const emailServiceModule = await import('./email-service.js');
      const emailService = emailServiceModule.emailService;
      console.log('📧 Email service imported successfully');
      console.log('📧 Sending email...');
      
      const emailSent = await emailService.sendEmail(
        to,
        '✅ Prueba de SMTP - MICAA Sistema',
        `
          <div style="font-family: Arial, sans-serif; padding: 20px; max-width: 600px; margin: 0 auto;">
            <h2 style="color: #2563eb;">🎉 ¡Correo de Prueba Exitoso!</h2>
            <p>Hola,</p>
            <p>Este es un correo de prueba del sistema MICAA para verificar que la configuración SMTP está funcionando correctamente.</p>
            <div style="background-color: #f3f4f6; padding: 15px; border-radius: 8px; margin: 20px 0;">
              <p style="margin: 0;"><strong>✓ Servidor SMTP:</strong> Configurado</p>
              <p style="margin: 5px 0;"><strong>✓ Autenticación:</strong> Exitosa</p>
              <p style="margin: 5px 0;"><strong>✓ Envío de correo:</strong> Funcionando</p>
            </div>
            <p>El sistema ahora puede enviar:</p>
            <ul>
              <li>Correos de recuperación de contraseña</li>
              <li>Notificaciones de registro</li>
              <li>Mensajes de bienvenida</li>
              <li>Solicitudes de contacto</li>
            </ul>
            <p style="margin-top: 30px; color: #6b7280; font-size: 14px;">
              Saludos,<br>
              <strong>MICAA Sistema</strong><br>
              Sistema Integral de Construcción y Arquitectura
            </p>
          </div>
        `
      );
      
      console.log('📧 Email send result:', emailSent);
      
      if (emailSent) {
        console.log('✅ Email sent successfully');
        res.json({ 
          success: true, 
          message: `✅ Correo de prueba enviado exitosamente a ${to}`
        });
      } else {
        console.log('❌ Email send failed');
        res.status(500).json({
          success: false,
          message: "Error al enviar el correo. Revisá la configuración SMTP."
        });
      }
    } catch (error) {
      console.error("Test email error:", error);
      res.status(500).json({ 
        message: "Error al enviar correo de prueba",
        error: error instanceof Error ? error.message : 'Unknown error'
      });
    }
  });

  // Users routes
  // /api/users: solo administradores (401 sin sesión, 403 si no es admin). Nunca devuelve hashes.
  const stripUserSecrets = <T extends Record<string, any>>(u: T) => {
    const { password, ...safe } = u ?? ({} as T);
    return safe;
  };
  const requireAdminLazy = (req: any, res: any, next: any) => requireAdmin(req, res, next);
  router.get('/users', requireAdminLazy, async (req, res) => {
    try {
      const allUsers = await db.select().from(users).orderBy(desc(users.createdAt));
      res.json(allUsers.map(stripUserSecrets));
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch users' });
    }
  });

  // Materials routes with category information and custom pricing
  router.get('/materials', async (req, res) => {
    try {
      // Deshabilitar caché
      res.set('Cache-Control', 'no-cache, no-store, must-revalidate');
      res.set('Pragma', 'no-cache');
      res.set('Expires', '0');
      
      const { search, category, limit = '50' } = req.query;
      
      // Try to get user ID from auth token if present (optional)
      let userId = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const token = authHeader.substring(7);
          console.log('🔑 Token received:', token.substring(0, 20) + '...');
          const decoded = jwt.verify(token, getJwtSecret()) as any;
          userId = decoded.userId;
          console.log('🔍 Materials request with user ID:', userId);
        } catch (error) {
          console.log('⚠️ Token validation failed:', error instanceof Error ? error.message : error);
        }
      } else {
        console.log('⚠️ No Authorization header found');
      }
      
      // Build where conditions
      let whereConditions = [];
      
      if (search && typeof search === 'string') {
        whereConditions.push(like(materials.name, `%${search}%`));
      }
      
      if (category && typeof category === 'string') {
        whereConditions.push(eq(materials.categoryId, parseInt(category)));
      }
      
      // Build the query
      let materialsData;
      if (whereConditions.length > 0) {
        const whereClause = whereConditions.length === 1 ? whereConditions[0] : and(...whereConditions);
        materialsData = await db.select().from(materials).where(whereClause).limit(parseInt(limit as string));
      } else {
        materialsData = await db.select().from(materials).limit(parseInt(limit as string));
      }
      
      // Get all categories
      const categories = await db.select().from(materialCategories).orderBy(asc(materialCategories.name));
      
      // Get user's custom prices if authenticated
      let userCustomPrices: any[] = [];
      if (userId) {
        userCustomPrices = await db.select().from(userMaterialPrices).where(eq(userMaterialPrices.userId, userId));
          console.log('🔧 Found custom prices for user:', userId, 'count:', userCustomPrices.length);
        userCustomPrices.forEach(cp => {
          console.log(`  - ${cp.originalMaterialName} -> ${cp.customMaterialName} (${cp.price})`);
        });
      } else {
        console.log('📋 No user authentication, showing public materials only');
      }
      
      // Combine materials with category information and create duplicates for custom pricing
      let allMaterials: any[] = [];
      
      // Add original materials
      materialsData.forEach(material => {
        const category = categories.find(c => c.id === material.categoryId);
        allMaterials.push({
          ...material,
          category: category || { id: 0, name: 'Sin Categoría' },
          hasCustomPrice: false,
          customPrice: null,
          isOriginal: true
        });
      });
      
      // Add custom price materials as separate entries
      if (userId) {
        userCustomPrices.forEach(customPrice => {
          const originalMaterial = materialsData.find(m => m.name === customPrice.originalMaterialName);
          if (originalMaterial) {
            const category = categories.find(c => c.id === originalMaterial.categoryId);
            allMaterials.push({
              ...originalMaterial,
              id: `custom_${originalMaterial.id}_${customPrice.id}`, // Unique ID for custom version
              name: customPrice.customMaterialName,
              price: parseFloat(customPrice.price.toString()),
              category: category || { id: 0, name: 'Sin Categoría' },
              hasCustomPrice: true,
              customPrice: {
                customPrice: customPrice.price,
                customName: customPrice.customMaterialName,
                reason: customPrice.reason,
                originalName: customPrice.originalMaterialName
              },
              isOriginal: false
            });
          }
        });
      }
      
      const materialsWithCategories = allMaterials;
      
      // Sort materials by category name, then by material name
      materialsWithCategories.sort((a, b) => {
        const categoryCompare = a.category.name.localeCompare(b.category.name);
        if (categoryCompare !== 0) return categoryCompare;
        return a.name.localeCompare(b.name);
      });
      
      res.json(materialsWithCategories);
    } catch (error) {
      console.error('Materials fetch error:', error);
      res.status(500).json({ error: 'Failed to fetch materials' });
    }
  });

  // Material categories
  router.get('/material-categories', async (req, res) => {
    try {
      const categories = await db.select().from(materialCategories).orderBy(asc(materialCategories.name));
      res.json(categories);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch material categories' });
    }
  });


  const parseCityQuery = (q: Record<string, unknown> | any): string => {
    const raw = typeof q?.ciudad === "string" ? q.ciudad : typeof q?.city === "string" ? q.city : "";
    const t = String(raw || "").trim();
    return t || "Santa Cruz";
  };

  // Activities routes with phase information
  // "Más usadas" (presupuestos + plantillas, con lista curada de respaldo) — server/activities-catalog.ts
  router.get('/activities/most-used', async (req: Request, res: Response) => {
    try {
      const city = parseCityQuery(req.query);
      const activities = await getMostUsedActivities(req.query.limit);
      const live = await liveUnitPricesForActivities(activities.map((a: any) => a.id), city);
      res.json({ activities: applyLiveUnitPrices(activities, live), city });
    } catch (error) {
      console.error('Most-used activities error:', error);
      res.status(500).json({ error: 'Failed to fetch most-used activities' });
    }
  });

  // Árbol del catálogo: fases activas en orden › familias › variantes (subfamilias) › actividades activas y públicas
  router.get('/activities/catalog', async (req: Request, res: Response) => {
    try {
      const city = parseCityQuery(req.query);
      res.set('Cache-Control', 'private, max-age=60');
      res.json({ phases: await getActivityCatalogTree(city), city });
    } catch (error) {
      console.error('Activity catalog error:', error);
      res.status(500).json({ error: 'Failed to fetch activity catalog' });
    }
  });

  // Listado / búsqueda (sin mayúsculas ni acentos, multi-palabra con sinónimos), ordenado por fase y nombre.
  // ?all=1 devuelve el catálogo completo (editor de presupuestos); por defecto limit=100.
  router.get('/activities', async (req: Request, res: Response) => {
    try {
      // Try to get user ID from auth token (optional)
      let userId: number | null = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const decoded = jwt.verify(authHeader.substring(7), getJwtSecret()) as any;
          userId = decoded.userId ?? null;
        } catch (error) {
          // token inválido: se responde como anónimo
        }
      }

      const q = req.query;
      const result = await listActivities({
        search: q.search, phase: q.phase, phaseId: q.phaseId, family: q.family, limit: q.limit,
        offset: q.offset, page: q.page, all: q.all, userId,
      });
      let activitiesWithPhases: any[] = result.rows;

      // Copias personalizadas del usuario (user_activities) se muestran justo después de su original.
      // No se incluyen con ?all=1 (editor): su id (+10000) no existe en activities y rompería budget_items.
      const isAll = q.all === '1' || q.all === 'true';
      if (userId && !isAll) {
        const userCustomActivities = await db.select({
          id: userActivities.id,
          originalActivityId: userActivities.originalActivityId,
          customActivityName: userActivities.customActivityName,
          phaseId: userActivities.phaseId,
          unit: userActivities.unit,
          description: userActivities.description,
        })
          .from(userActivities)
          .where(eq(userActivities.userId, userId));

        const customActivitiesFormatted = userCustomActivities.map(customActivity => ({
          id: customActivity.id + 10000, // Use a different ID range to avoid conflicts
          phaseId: customActivity.phaseId,
          name: customActivity.customActivityName,
          unit: customActivity.unit,
          description: customActivity.description,
          unitPrice: "0",
          phase: result.phases.find(p => p.id === customActivity.phaseId) || { id: 0, name: 'Sin Fase', description: '' },
          isOriginal: false,
          hasCustomActivity: true,
          originalActivityId: customActivity.originalActivityId
        }));

        const mergedActivities: any[] = [];
        for (const activity of activitiesWithPhases) {
          const hasCustom = userCustomActivities.some(custom => custom.originalActivityId === activity.id);
          mergedActivities.push({ ...activity, hasCustomActivity: hasCustom });
          const customActivity = customActivitiesFormatted.find(custom => custom.originalActivityId === activity.id);
          // La copia del usuario se ubica en la fase ACTUAL de su original (las fases antiguas están desactivadas).
          if (customActivity) mergedActivities.push({ ...customActivity, phaseId: activity.phaseId, phase: activity.phase, family: activity.family });
        }
        activitiesWithPhases = mergedActivities;
      }

      const city = parseCityQuery(q);
      const live = await liveUnitPricesForActivities(
        activitiesWithPhases.map((a: any) => a.id),
        city,
      );
      activitiesWithPhases = applyLiveUnitPrices(activitiesWithPhases, live);

      res.json({
        activities: activitiesWithPhases,
        totalCount: result.totalCount,
        currentPage: result.currentPage,
        totalPages: result.totalPages,
        limit: result.limit,
        offset: result.offset,
        city,
      });
    } catch (error) {
      console.error('Activities fetch error:', error);
      res.status(500).json({ error: 'Failed to fetch activities' });
    }
  });

  // Get activity compositions
  router.get('/activities/:id/compositions', async (req, res) => {
    try {
      const activityId = parseInt(req.params.id);
      if (isNaN(activityId)) {
        return res.status(400).json({ error: 'Invalid activity ID' });
      }

      let compositions;
      
      // Check if this is a custom activity (ID > 10000)
      if (activityId > 10000) {
        const realActivityId = activityId - 10000;
        console.log(`🔧 Getting compositions for custom activity ${activityId} (real ID: ${realActivityId})`);
        compositions = await db.select()
          .from(userActivityCompositions)
          .where(eq(userActivityCompositions.userActivityId, realActivityId));
      } else {
        console.log(`🔧 Getting compositions for original activity ${activityId}`);
        compositions = await db.select()
          .from(activityCompositions)
          .where(eq(activityCompositions.activityId, activityId));
      }

      console.log(`📋 Found ${compositions.length} compositions for activity ${activityId}`);
      res.json(compositions);
    } catch (error) {
      console.error('Activity compositions fetch error:', error);
      res.status(500).json({ error: 'Failed to fetch activity compositions' });
    }
  });

  // Get activity APU calculation
  router.get('/activities/:id/apu-calculation', async (req, res) => {
    try {
      const activityId = parseInt(req.params.id);
      if (isNaN(activityId)) {
        return res.status(400).json({ error: 'Invalid activity ID' });
      }

      // APU en vivo (sin proyecto: porcentajes por defecto del proyecto, ciudad ?ciudad= o SCZ)
      const { calculateAPU } = await import('./apu-calculator');
      const ciudad = typeof req.query.ciudad === 'string' ? req.query.ciudad
        : typeof req.query.city === 'string' ? req.query.city : null;
      const calculation = await calculateAPU(activityId, { city: ciudad, includeOptions: false });
      
      res.json(calculation);
    } catch (error) {
      console.error('APU calculation error:', error);
      res.status(500).json({ error: 'Failed to calculate APU' });
    }
  });

  // Duplicate activity for user customization
  router.post('/activities/:id/duplicate', async (req, res) => {
    try {
      const activityId = parseInt(req.params.id);
      if (isNaN(activityId)) {
        return res.status(400).json({ error: 'Invalid activity ID' });
      }

      // Get user ID from auth token
      let userId = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const token = authHeader.substring(7);
          const decoded = jwt.verify(token, getJwtSecret()) as any;
          userId = decoded.userId;
        } catch (error) {
          return res.status(401).json({ error: 'Invalid authentication token' });
        }
      } else {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Get original activity
      const [originalActivity] = await db.select().from(activities).where(eq(activities.id, activityId));
      if (!originalActivity) {
        return res.status(404).json({ error: 'Activity not found' });
      }

      // Check if user already has this activity duplicated
      const existingDuplicate = await db.select()
        .from(userActivities)
        .where(and(
          eq(userActivities.userId, userId),
          eq(userActivities.originalActivityId, activityId)
        ));

      if (existingDuplicate.length > 0) {
        return res.status(400).json({ error: 'Activity already duplicated by this user' });
      }

      // Create user activity
      const [userActivity] = await db.insert(userActivities).values({
        userId,
        originalActivityId: activityId,
        originalActivityName: originalActivity.name,
        customActivityName: `${originalActivity.name} (Personalizada)`,
        phaseId: originalActivity.phaseId,
        unit: originalActivity.unit,
        description: originalActivity.description,
        reason: 'Actividad duplicada para personalización'
      }).returning();

      // Get original activity compositions
      const originalCompositions = await db.select()
        .from(activityCompositions)
        .where(eq(activityCompositions.activityId, activityId));

      // Duplicate compositions for user activity
      if (originalCompositions.length > 0) {
        const userCompositions = originalCompositions.map(comp => ({
          userActivityId: userActivity.id,
          materialId: comp.materialId,
          laborId: comp.laborId,
          toolId: comp.toolId,
          description: comp.description,
          unit: comp.unit,
          quantity: comp.quantity,
          unitCost: comp.unitCost,
          type: comp.type
        }));

        await db.insert(userActivityCompositions).values(userCompositions);
      }

      console.log(`✅ Activity ${activityId} duplicated for user ${userId} as user activity ${userActivity.id}`);
      
      res.json({
        success: true,
        userActivity,
        message: 'Activity duplicated successfully'
      });
    } catch (error) {
      console.error('Activity duplication error:', error);
      res.status(500).json({ error: 'Failed to duplicate activity' });
    }
  });

  // Update user activity composition
  router.put('/user-activities/:userActivityId/compositions/:compositionId', async (req, res) => {
    try {
      const userActivityId = parseInt(req.params.userActivityId);
      const compositionId = parseInt(req.params.compositionId);
      const { quantity, unitCost, description } = req.body;

      if (isNaN(userActivityId) || isNaN(compositionId)) {
        return res.status(400).json({ error: 'Invalid IDs' });
      }

      // Get user ID from auth token
      let userId = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const token = authHeader.substring(7);
          const decoded = jwt.verify(token, getJwtSecret()) as any;
          userId = decoded.userId;
        } catch (error) {
          return res.status(401).json({ error: 'Invalid authentication token' });
        }
      } else {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Verify the user owns this activity
      const [userActivity] = await db.select()
        .from(userActivities)
        .where(and(
          eq(userActivities.id, userActivityId),
          eq(userActivities.userId, userId)
        ));

      if (!userActivity) {
        return res.status(404).json({ error: 'User activity not found or access denied' });
      }

      // Update the composition
      const [updatedComposition] = await db.update(userActivityCompositions)
        .set({
          quantity: quantity ? String(quantity) : undefined,
          unitCost: unitCost ? String(unitCost) : undefined,
          description: description || undefined,
          updatedAt: new Date()
        })
        .where(and(
          eq(userActivityCompositions.id, compositionId),
          eq(userActivityCompositions.userActivityId, userActivityId)
        ))
        .returning();

      if (!updatedComposition) {
        return res.status(404).json({ error: 'Composition not found' });
      }

      console.log(`✅ Updated composition ${compositionId} for user activity ${userActivityId}`);
      res.json({ success: true, composition: updatedComposition });
    } catch (error) {
      console.error('Composition update error:', error);
      res.status(500).json({ error: 'Failed to update composition' });
    }
  });

  // Add new composition to user activity
  router.post('/user-activities/:userActivityId/compositions', async (req, res) => {
    try {
      const userActivityId = parseInt(req.params.userActivityId);
      const { type, description, unit, quantity, unitCost, materialId, laborId, toolId } = req.body;

      if (isNaN(userActivityId)) {
        return res.status(400).json({ error: 'Invalid user activity ID' });
      }

      // Get user ID from auth token
      let userId = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const token = authHeader.substring(7);
          const decoded = jwt.verify(token, getJwtSecret()) as any;
          userId = decoded.userId;
        } catch (error) {
          return res.status(401).json({ error: 'Invalid authentication token' });
        }
      } else {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Verify the user owns this activity
      const [userActivity] = await db.select()
        .from(userActivities)
        .where(and(
          eq(userActivities.id, userActivityId),
          eq(userActivities.userId, userId)
        ));

      if (!userActivity) {
        return res.status(404).json({ error: 'User activity not found or access denied' });
      }

      // Create new composition
      const [newComposition] = await db.insert(userActivityCompositions).values({
        userActivityId,
        type: type || 'material',
        description: description || '',
        unit: unit || 'UN',
        quantity: String(quantity || 1),
        unitCost: String(unitCost || 0),
        materialId: materialId || null,
        laborId: laborId || null,
        toolId: toolId || null
      }).returning();

      console.log(`✅ Added new composition to user activity ${userActivityId}`);
      res.json({ success: true, composition: newComposition });
    } catch (error) {
      console.error('Composition creation error:', error);
      res.status(500).json({ error: 'Failed to create composition' });
    }
  });

  // Delete user activity composition
  router.delete('/user-activities/:userActivityId/compositions/:compositionId', async (req, res) => {
    try {
      const userActivityId = parseInt(req.params.userActivityId);
      const compositionId = parseInt(req.params.compositionId);

      if (isNaN(userActivityId) || isNaN(compositionId)) {
        return res.status(400).json({ error: 'Invalid IDs' });
      }

      // Get user ID from auth token
      let userId = null;
      const authHeader = req.headers.authorization;
      if (authHeader && authHeader.startsWith('Bearer ')) {
        try {
          const token = authHeader.substring(7);
          const decoded = jwt.verify(token, getJwtSecret()) as any;
          userId = decoded.userId;
        } catch (error) {
          return res.status(401).json({ error: 'Invalid authentication token' });
        }
      } else {
        return res.status(401).json({ error: 'Authentication required' });
      }

      // Verify the user owns this activity
      const [userActivity] = await db.select()
        .from(userActivities)
        .where(and(
          eq(userActivities.id, userActivityId),
          eq(userActivities.userId, userId)
        ));

      if (!userActivity) {
        return res.status(404).json({ error: 'User activity not found or access denied' });
      }

      // Delete the composition
      const deletedComposition = await db.delete(userActivityCompositions)
        .where(and(
          eq(userActivityCompositions.id, compositionId),
          eq(userActivityCompositions.userActivityId, userActivityId)
        ))
        .returning();

      if (deletedComposition.length === 0) {
        return res.status(404).json({ error: 'Composition not found' });
      }

      console.log(`✅ Deleted composition ${compositionId} from user activity ${userActivityId}`);
      res.json({ success: true, message: 'Composition deleted successfully' });
    } catch (error) {
      console.error('Composition deletion error:', error);
      res.status(500).json({ error: 'Failed to delete composition' });
    }
  });

  // Get user activities for statistics
  router.get('/user-activities', requireAuth, async (req: any, res) => {
    try {
      const userId = req.user.id;
      
      const userDuplicatedActivities = await db.select({
        id: userActivities.id,
        originalActivityId: userActivities.originalActivityId,
        customActivityName: userActivities.customActivityName,
        phaseId: userActivities.phaseId,
        unit: userActivities.unit,
        description: userActivities.description,
        createdAt: userActivities.createdAt,
        updatedAt: userActivities.updatedAt
      })
      .from(userActivities)
      .where(eq(userActivities.userId, userId))
      .orderBy(desc(userActivities.createdAt));

      console.log(`📋 Found ${userDuplicatedActivities.length} duplicated activities for user ${userId}`);
      res.json(userDuplicatedActivities);
    } catch (error) {
      console.error('Error fetching user activities:', error);
      res.status(500).json({ error: 'Failed to fetch user activities' });
    }
  });

  // ==================== CUSTOM ACTIVITIES (COMPLETELY NEW) ====================
  
  // Get all custom activities for authenticated user
  router.get('/custom-activities', requireAuth, async (req: any, res) => {
    try {
      const userId = req.user.id;
      
      const userCustomActivities = await db.select({
        id: customActivities.id,
        name: customActivities.name,
        unit: customActivities.unit,
        description: customActivities.description,
        phaseId: customActivities.phaseId,
        createdAt: customActivities.createdAt,
        updatedAt: customActivities.updatedAt,
        phaseName: constructionPhases.name
      })
      .from(customActivities)
      .leftJoin(constructionPhases, eq(customActivities.phaseId, constructionPhases.id))
      .where(eq(customActivities.userId, userId))
      .orderBy(desc(customActivities.createdAt));

      console.log(`📋 Found ${userCustomActivities.length} custom activities for user ${userId}`);
      res.json(userCustomActivities);
    } catch (error) {
      console.error('Error fetching custom activities:', error);
      res.status(500).json({ error: 'Failed to fetch custom activities' });
    }
  });

  // Create new custom activity
  router.post('/custom-activities', requireAuth, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const { name, unit, description, phaseId } = req.body;

      if (!name || !unit) {
        return res.status(400).json({ error: 'Name and unit are required' });
      }

      const [newActivity] = await db.insert(customActivities).values({
        userId,
        name,
        unit,
        description,
        phaseId: phaseId || null
      }).returning();

      console.log(`✅ Created custom activity "${name}" for user ${userId}`);
      res.status(201).json(newActivity);
    } catch (error) {
      console.error('Error creating custom activity:', error);
      res.status(500).json({ error: 'Failed to create custom activity' });
    }
  });

  // Get compositions for custom activity
  router.get('/custom-activities/:id/compositions', requireAuth, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const activityId = parseInt(req.params.id);

      if (isNaN(activityId)) {
        return res.status(400).json({ error: 'Invalid activity ID' });
      }

      // Verify user owns the activity
      const [activity] = await db.select()
        .from(customActivities)
        .where(and(
          eq(customActivities.id, activityId),
          eq(customActivities.userId, userId)
        ));

      if (!activity) {
        return res.status(404).json({ error: 'Custom activity not found or access denied' });
      }

      // Get compositions
      const compositions = await db.select()
        .from(customActivityCompositions)
        .where(eq(customActivityCompositions.customActivityId, activityId))
        .orderBy(customActivityCompositions.type, customActivityCompositions.description);

      console.log(`📋 Found ${compositions.length} compositions for custom activity ${activityId}`);
      res.json(compositions);
    } catch (error) {
      console.error('Error fetching custom activity compositions:', error);
      res.status(500).json({ error: 'Failed to fetch compositions' });
    }
  });

  // Add composition to custom activity
  router.post('/custom-activities/:id/compositions', requireAuth, async (req: any, res) => {
    try {
      const userId = req.user.id;
      const activityId = parseInt(req.params.id);
      const { type, description, unit, quantity, unitCost, materialId, laborId, toolId } = req.body;

      if (isNaN(activityId)) {
        return res.status(400).json({ error: 'Invalid activity ID' });
      }

      if (!type || !description || !unit) {
        return res.status(400).json({ error: 'Type, description, and unit are required' });
      }

      // Verify user owns the activity
      const [activity] = await db.select()
        .from(customActivities)
        .where(and(
          eq(customActivities.id, activityId),
          eq(customActivities.userId, userId)
        ));

      if (!activity) {
        return res.status(404).json({ error: 'Custom activity not found or access denied' });
      }

      const [newComposition] = await db.insert(customActivityCompositions).values({
        customActivityId: activityId,
        type,
        description,
        unit,
        quantity: quantity || 0,
        unitCost: unitCost || 0,
        materialId,
        laborId,
        toolId
      }).returning();

      console.log(`✅ Added composition "${description}" to custom activity ${activityId}`);
      res.status(201).json(newComposition);
    } catch (error) {
      console.error('Error adding custom activity composition:', error);
      res.status(500).json({ error: 'Failed to add composition' });
    }
  });

  // Construction phases
  router.get('/construction-phases', async (req, res) => {
    try {
      // Solo fases activas, en orden constructivo (?includeInactive=1 → todas, p. ej. para nombrar fases antiguas)
      const includeInactive = req.query.includeInactive === '1' || req.query.includeInactive === 'true';
      res.json(await listPhases(includeInactive));
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch construction phases' });
    }
  });

  // Projects routes
  router.get('/projects', async (req, res) => {
    try {
      const allProjects = await db.select().from(projects).orderBy(desc(projects.createdAt));
      res.json(allProjects);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch projects' });
    }
  });

  // Supplier companies routes
  router.get('/suppliers', async (req: Request, res: Response) => {
    try {
      const { search, specialty, limit = '20' } = req.query;
      
      let whereConditions = [eq(supplierCompanies.isActive, true)];
      
      if (search && typeof search === 'string') {
        whereConditions.push(like(supplierCompanies.companyName, `%${search}%`));
      }
      
      const suppliers = await db.select()
        .from(supplierCompanies)
        .where(and(...whereConditions))
        .limit(parseInt(limit as string));
      res.json(suppliers);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch suppliers' });
    }
  });

  // Tools routes
  router.get('/tools', async (req, res) => {
    try {
      const toolsList = await db.select().from(tools).where(eq(tools.isActive, true)).orderBy(asc(tools.name));
      res.json(toolsList);
    } catch (error) {
      console.error('Tools fetch error:', error);
      res.status(500).json({ error: 'Failed to fetch tools' });
    }
  });

  // Labor categories routes
  router.get('/labor-categories', async (req, res) => {
    try {
      const laborList = await db.select().from(laborCategories).where(eq(laborCategories.isActive, true)).orderBy(asc(laborCategories.name));
      res.json(laborList);
    } catch (error) {
      console.error('Labor categories fetch error:', error);
      res.status(500).json({ error: 'Failed to fetch labor categories' });
    }
  });

  // Update labor category hourly rate (admin only)
  router.put('/labor-categories/:id', requireAuth, async (req, res) => {
    try {
      const user = req.user;
      if (user.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const { id } = req.params;
      const { hourlyRate } = req.body;

      if (!hourlyRate || isNaN(parseFloat(hourlyRate))) {
        return res.status(400).json({ error: 'Valid hourly rate is required' });
      }

      const result = await db.update(laborCategories)
        .set({ 
          hourlyRate: hourlyRate,
          updatedAt: new Date()
        })
        .where(eq(laborCategories.id, parseInt(id)))
        .returning();

      if (result.length === 0) {
        return res.status(404).json({ error: 'Labor category not found' });
      }

      console.log(`Labor category ${id} updated: hourly rate = ${hourlyRate} BOB`);
      res.json({ 
        success: true, 
        message: 'Hourly rate updated successfully',
        category: result[0]
      });
    } catch (error) {
      console.error('Labor category update error:', error);
      res.status(500).json({ error: 'Failed to update labor category' });
    }
  });

  // City price factors
  router.get('/city-factors', async (req, res) => {
    try {
      const factors = await db.select().from(cityPriceFactors).where(eq(cityPriceFactors.isActive, true));
      res.json(factors);
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch city factors' });
    }
  });

  // User custom material pricing endpoints
  router.post('/materials/:id/custom-price', requireAuth, async (req: any, res) => {
    try {
      const materialId = parseInt(req.params.id);
      const {
        customPrice,
        price,
        reason,
        city,
        isPublic,
        customMaterialName,
        unit,
      } = req.body;
      const userId = req.user.id;
      const priceValue = parseFloat(customPrice ?? price);

      if (!priceValue || priceValue <= 0) {
        return res.status(400).json({ error: 'Precio personalizado inválido' });
      }

      const publicFlagEarly = isPublic === true || isPublic === 'true';
      const cityTrim = typeof city === 'string' ? city.trim() : '';
      if (publicFlagEarly && !cityTrim) {
        return res.status(400).json({ error: 'La ciudad es obligatoria para publicar un precio' });
      }

      const material = await db.select().from(materials).where(eq(materials.id, materialId)).limit(1);
      if (material.length === 0) {
        return res.status(404).json({ error: 'Material no encontrado' });
      }

      const existingCustomPrice = await db.select()
        .from(userMaterialPrices)
        .where(and(
          eq(userMaterialPrices.userId, userId),
          eq(userMaterialPrices.materialId, materialId)
        ))
        .limit(1);

      const displayName = customMaterialName || `${material[0].name} (Personalizado)`;
      const publicFlag = isPublic === true || isPublic === 'true';

      // Si el usuario tiene empresa en la guía, enlazar la cotización pública a esa empresa
      let supplierCompanyId: number | null = existingCustomPrice[0]?.supplierCompanyId ?? null;
      if (publicFlag) {
        const owned = await db.select({ id: supplierCompanies.id })
          .from(supplierCompanies)
          .where(and(eq(supplierCompanies.userId, userId), eq(supplierCompanies.isActive, true)))
          .limit(1);
        if (owned[0]) supplierCompanyId = owned[0].id;
      }

      if (existingCustomPrice.length > 0) {
        const updated = await db.update(userMaterialPrices)
          .set({
            price: priceValue.toString(),
            customMaterialName: displayName,
            unit: unit || material[0].unit,
            reason: reason || 'Precio personalizado actualizado',
            city: (typeof city === 'string' && city.trim()) ? city.trim() : existingCustomPrice[0].city,
            isPublic: publicFlag,
            supplierCompanyId: publicFlag ? supplierCompanyId : existingCustomPrice[0].supplierCompanyId,
            updatedAt: new Date()
          })
          .where(eq(userMaterialPrices.id, existingCustomPrice[0].id))
          .returning();

        res.json({ success: true, customPrice: updated[0] });
      } else {
        const newCustomPrice = await db.insert(userMaterialPrices)
          .values({
            userId,
            materialId,
            originalMaterialName: material[0].name,
            customMaterialName: displayName,
            price: priceValue.toString(),
            unit: unit || material[0].unit,
            reason: reason || 'Precio personalizado',
            city: (typeof city === 'string' && city.trim()) ? city.trim() : null,
            isPublic: publicFlag,
            supplierCompanyId: publicFlag ? supplierCompanyId : null,
          })
          .returning();

        res.json({ success: true, customPrice: newCustomPrice[0] });
      }
    } catch (error) {
      console.error('Error saving custom price:', error);
      res.status(500).json({ error: 'Error al guardar precio personalizado' });
    }
  });

  router.delete('/materials/:id/custom-price', requireAuth, async (req: any, res) => {
    try {
      const materialId = parseInt(req.params.id);
      const userId = req.user.id;

      // Get the original material
      const material = await db.select().from(materials).where(eq(materials.id, materialId)).limit(1);
      if (material.length === 0) {
        return res.status(404).json({ error: 'Material no encontrado' });
      }

      // Delete user's custom price
      await db.delete(userMaterialPrices)
        .where(and(
          eq(userMaterialPrices.userId, userId),
          eq(userMaterialPrices.originalMaterialName, material[0].name)
        ));

      res.json({ success: true, message: 'Precio personalizado eliminado' });
    } catch (error) {
      console.error('Error removing custom price:', error);
      res.status(500).json({ error: 'Error al eliminar precio personalizado' });
    }
  });

  // Statistics route
  router.get('/stats', async (req: Request, res: Response) => {
    try {
      const userCount = await db.select({ count: sql`count(*)`.as('count') }).from(users);
      const materialCount = await db.select({ count: sql`count(*)`.as('count') }).from(materials);
      const activityCount = await db.select({ count: sql`count(*)`.as('count') }).from(activities);
      const supplierCount = await db.select({ count: sql`count(*)`.as('count') }).from(supplierCompanies);
      
      res.json({
        users: Number(userCount[0]?.count) || 0,
        materials: Number(materialCount[0]?.count) || 0,
        activities: Number(activityCount[0]?.count) || 0,
        suppliers: Number(supplierCount[0]?.count) || 0
      });
    } catch (error) {
      res.status(500).json({ error: 'Failed to fetch statistics' });
    }
  });

  // Public routes (no authentication required)
  app.get("/api/public/material-price/:id", async (req: Request, res: Response) => {
    try {
      const id = parseInt(req.params.id);
      if (!id || Number.isNaN(id)) {
        return res.status(400).json({ message: "ID inválido" });
      }
      const ciudad = typeof req.query.ciudad === "string" ? req.query.ciudad : null;
      const payload = await getPublicMaterialPrice(id, ciudad);
      if (!payload) {
        return res.status(404).json({ message: "Material no encontrado" });
      }
      // Plan Pro: fuera de los últimos actualizados, Gratis ve el material pero sin precios.
      const planUser = await optionalUser(req);
      if (!computePlan(planUser).isPro && !(await freeMaterialIds()).has(id)) {
        return res.json({
          materialId: payload.materialId,
          name: payload.name,
          unit: payload.unit,
          category: payload.category,
          weightKg: null,
          pricePerKg: null,
          basePrice: null,
          baseLabel: "",
          catalogAgeDays: payload.catalogAgeDays,
          quotes: [],
          pRed: null,
          confidence: "locked",
          city: (payload as any).city ?? null,
          cityFactor: null,
          locked: true,
        });
      }
      res.json(payload);
    } catch (error) {
      console.error("Error fetching material price:", error);
      res.status(500).json({ message: "Failed to fetch material price" });
    }
  });

  app.get("/api/public/materials", async (req: Request, res: Response) => {
    try {
      const q = String(req.query.q || req.query.search || "").trim();
      const limitRaw = parseInt(String(req.query.limit || "50"), 10);
      const limit = Math.min(Number.isFinite(limitRaw) && limitRaw > 0 ? limitRaw : 50, 100);

      // Hide soft-deactivated duplicates ([DUPLICADO …] / priceOrigin=duplicado)
      const notDeactivated = sql`(coalesce(${materials.priceOrigin}, '') <> 'duplicado' AND ${materials.name} NOT LIKE '[DUPLICADO%')`;

      let materialsData;
      if (q) {
        // Busqueda amplia: case-insensitive, multi-palabra (AND), nombre o descripcion
        const tokens = q
          .split(/\s+/)
          .map((s) => s.trim())
          .filter((s) => s.length >= 2)
          .slice(0, 6);
        const terms = tokens.length > 0 ? tokens : [q];
        const tokenClauses = terms.map((term) =>
          or(
            ilike(materials.name, `%${term}%`),
            ilike(materials.description, `%${term}%`),
          ),
        );
        materialsData = await db
          .select()
          .from(materials)
          .where(and(notDeactivated, ...tokenClauses))
          .limit(limit);
      } else {
        materialsData = await db.select().from(materials).where(notDeactivated).limit(limit);
      }

      const categories = await db.select().from(materialCategories).orderBy(asc(materialCategories.name));
      
      const planUser = await optionalUser(req);
      const freeIds = computePlan(planUser).isPro ? null : await freeMaterialIds();
      const materialsWithCategories = materialsData.map(material => {
        const category = categories.find(c => c.id === material.categoryId);
        const locked = !!freeIds && !freeIds.has(material.id);
        return {
          ...material,
          ...(locked ? { price: null, rebasedPrice: null } : {}),
          locked,
          category: category || { id: 0, name: 'Sin Categoría' }
        };
      });
      
      materialsWithCategories.sort((a, b) => {
        const categoryCompare = a.category.name.localeCompare(b.category.name);
        if (categoryCompare !== 0) return categoryCompare;
        return a.name.localeCompare(b.name);
      });
      
      res.json(materialsWithCategories);
    } catch (error) {
      console.error("Error fetching public materials:", error);
      res.status(500).json({ message: "Failed to fetch materials" });
    }
  });

  app.get("/api/public/material-categories", async (req: Request, res: Response) => {
    try {
      const categories = await db.select().from(materialCategories);
      res.json(categories);
    } catch (error) {
      console.error("Error fetching public categories:", error);
      res.status(500).json({ message: "Failed to fetch categories" });
    }
  });

  app.get("/api/public/construction-news", async (req: Request, res: Response) => {
    try {
      const news = await db
        .select()
        .from(constructionNews)
        .where(eq(constructionNews.isActive, true))
        .orderBy(desc(constructionNews.publishedAt))
        .limit(20);

      res.json(news);
    } catch (error) {
      console.error("Error fetching construction news:", error);
      res.status(500).json({ message: "Failed to fetch construction news" });
    }
  });

  // Forzar actualización manual de noticias (para testing/admin)
  app.post("/api/admin/update-news", requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      if (req.user?.role !== 'admin') {
        return res.status(403).json({ message: 'Acceso denegado: Se requiere rol de administrador' });
      }
      const { newsScraperService } = await import("./news-scraper");
      await newsScraperService.updateNews();
      
      const updatedNews = await db
        .select()
        .from(constructionNews)
        .where(eq(constructionNews.isActive, true))
        .orderBy(desc(constructionNews.publishedAt))
        .limit(20);

      res.json({ 
        message: "Noticias actualizadas exitosamente",
        count: updatedNews.length,
        news: updatedNews 
      });
    } catch (error) {
      console.error("Error updating news:", error);
      res.status(500).json({ message: "Failed to update news" });
    }
  });

  app.get("/api/public/dual-advertisements", async (req: Request, res: Response) => {
    try {
      const activeAds = await db
        .select({
          id: companyAdvertisements.id,
          title: companyAdvertisements.title,
          description: companyAdvertisements.description,
          imageUrl: companyAdvertisements.imageUrl,
          linkUrl: companyAdvertisements.linkUrl,
          viewCount: companyAdvertisements.viewCount,
          clickCount: companyAdvertisements.clickCount,
          supplier: {
            id: supplierCompanies.id,
            companyName: supplierCompanies.companyName,
            city: supplierCompanies.city,
            phone: supplierCompanies.phone,
          }
        })
        .from(companyAdvertisements)
        .leftJoin(supplierCompanies, eq(companyAdvertisements.supplierId, supplierCompanies.id))
        .where(
          and(
            eq(companyAdvertisements.isActive, true),
            sql`(${companyAdvertisements.endDate} IS NULL OR ${companyAdvertisements.endDate} > NOW())`,
            sql`(${companyAdvertisements.startDate} IS NULL OR ${companyAdvertisements.startDate} <= NOW())`
          )
        )
        .orderBy(sql`RANDOM()`)
        .limit(20);

      // Increment view counts
      for (const ad of activeAds) {
        await db
          .update(companyAdvertisements)
          .set({ viewCount: sql`${companyAdvertisements.viewCount} + 1` })
          .where(eq(companyAdvertisements.id, ad.id));
      }

      res.json(activeAds);
    } catch (error) {
      console.error("Error fetching advertisements:", error);
      res.status(500).json({ message: "Failed to fetch advertisements" });
    }
  });

  app.get("/api/statistics", async (req: Request, res: Response) => {
    try {
      const [materialsCount] = await db.select({ count: sql`count(*)`.as('count') }).from(materials);
      const [activitiesCount] = await db.select({ count: sql`count(*)`.as('count') }).from(activities);
      const [suppliersCount] = await db.select({ count: sql`count(*)`.as('count') }).from(supplierCompanies);
      const [usersCount] = await db.select({ count: sql`count(*)`.as('count') }).from(users);
      // Query budgets and projects with error handling
      let budgetsCount = { count: 0 };
      let projectsCount = { count: 0 };
      let totalValue = { total: 0 };
      
      try {
        [budgetsCount] = await db.select({ count: sql`count(*)`.as('count') }).from(budgets);
      } catch (e) {
        console.log('Budgets table query failed, using direct SQL');
        const result = await db.execute(sql`SELECT count(*) as count FROM budgets`);
        budgetsCount = { count: Number(result.rows[0].count) };
      }
      
      try {
        [projectsCount] = await db.select({ count: sql`count(*)`.as('count') }).from(projects);
      } catch (e) {
        console.log('Projects table query failed, using direct SQL');
        const result = await db.execute(sql`SELECT count(*) as count FROM projects`);
        projectsCount = { count: Number(result.rows[0].count) };
      }
      
      try {
        [totalValue] = await db.select({ total: sql`coalesce(sum(total), 0)`.as('total') }).from(budgets);
      } catch (e) {
        console.log('Budget total query failed, using direct SQL');
        const result = await db.execute(sql`SELECT coalesce(sum(total), 0) as total FROM budgets`);
        totalValue = { total: Number(result.rows[0].total) };
      }
      
      res.json({
        totalMaterials: Number(materialsCount.count),
        totalActivities: Number(activitiesCount.count),
        totalSuppliers: Number(suppliersCount.count),
        totalUsers: Number(usersCount.count),
        activeBudgets: Number(budgetsCount.count),
        totalProjects: Number(projectsCount.count),
        totalProjectValue: Number(totalValue.total),
        // Legacy format for backward compatibility
        materials: Number(materialsCount.count),
        activities: Number(activitiesCount.count),
        suppliers: Number(suppliersCount.count),
        users: Number(usersCount.count)
      });
    } catch (error) {
      console.error("Error fetching statistics:", error);
      res.status(500).json({ message: "Failed to fetch statistics" });
    }
  });

  // Fix composition connections - Development tool
  app.post('/api/admin/fix-composition-connections', requireAuth, async (req: Request, res: Response) => {
    try {
      if (req.user?.role !== 'admin') {
        return res.status(403).json({ error: 'Admin access required' });
      }

      const { fixCompositionConnections } = await import('./fix-composition-connections.js');
      const results = await fixCompositionConnections();
      
      res.json({
        success: true,
        message: 'Composition connections fixed successfully',
        results
      });
    } catch (error) {
      console.error('❌ Error fixing composition connections:', error);
      res.status(500).json({ error: 'Failed to fix composition connections' });
    }
  });

  app.get("/api/growth-data", async (req, res) => {
    try {
      // Generate realistic growth data for the last 6 months
      const months = ['Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
      const growthData = months.map((month, index) => ({
        month,
        users: 120 + (index * 25) + Math.floor(Math.random() * 20),
        projects: 45 + (index * 8) + Math.floor(Math.random() * 10),
        budgets: 75 + (index * 15) + Math.floor(Math.random() * 15),
        suppliers: 30 + (index * 5) + Math.floor(Math.random() * 8),
        materials: 1200 + (index * 100) + Math.floor(Math.random() * 50),
        activities: 300 + (index * 25) + Math.floor(Math.random() * 20)
      }));
      
      res.json(growthData);
    } catch (error) {
      console.error("Error fetching growth data:", error);
      res.status(500).json({ message: "Failed to fetch growth data" });
    }
  });

  app.get("/api/growth-data", async (req, res) => {
    try {
      // Simple growth data for dashboard
      res.json([
        { month: "Ene", materials: 1200, activities: 300 },
        { month: "Feb", materials: 1400, activities: 350 },
        { month: "Mar", materials: 1600, activities: 400 },
        { month: "Abr", materials: 1762, activities: 455 }
      ]);
    } catch (error) {
      res.status(500).json({ message: "Failed to fetch growth data" });
    }
  });

  // Authentication routes (must be before /api middleware)
  app.post("/api/auth/login", async (req, res) => {
    try {
      const { username, password } = req.body;
      
      if (!username || !password) {
        return res.status(400).json({ message: "Username and password required" });
      }

      const user = await db.select().from(users).where(eq(users.username, username)).limit(1);
      if (user.length === 0) {
        return res.status(401).json({ message: "Invalid credentials" });
      }

      // Verificar contraseña con bcrypt
      const bcrypt = await import('bcryptjs');
      const isValidPassword = await bcrypt.default.compare(password, user[0].password);
      
      if (isValidPassword) {
        // Dispositivo recordado (1 año, cookie httpOnly). Si la tabla user_sessions aún no existe, sigue el JWT de siempre.
        try {
          const { token: sessionToken } = await waAuth.sessions.start(req, res, user[0] as any, 'password');
          await dbUserStore.touchLastLogin(user[0].id);
          return res.json({
            success: true,
            user: { id: user[0].id, username: user[0].username, email: user[0].email, role: user[0].role },
            token: sessionToken,
          });
        } catch (sessionError) {
          console.warn("Login: sesión de dispositivo no disponible, usando JWT legacy:", (sessionError as any)?.message);
        }
        // Generar token JWT real
        const jwt = await import('jsonwebtoken');
        const token = jwt.default.sign(
          {
            userId: user[0].id,
            username: user[0].username,
            email: user[0].email,
            role: user[0].role
          },
          getJwtSecret(),
          { expiresIn: '24h' }
        );
        
        res.json({
          success: true,
          user: {
            id: user[0].id,
            username: user[0].username,
            email: user[0].email,
            role: user[0].role
          },
          token: token
        });
      } else {
        res.status(401).json({ message: "Invalid credentials" });
      }
    } catch (error) {
      console.error("Login error:", error);
      res.status(500).json({ message: "Internal server error" });
    }
  });

  // WhatsApp verification - Send code
  app.post("/api/auth/whatsapp/send-code", async (req, res) => {
    try {
      const { phone, type = 'register' } = req.body;
      
      if (!phone) {
        return res.status(400).json({ message: "Número de teléfono requerido" });
      }

      // For registration, check if phone already exists
      if (type === 'register') {
        const existingUser = await db.select().from(users).where(eq(users.phone, phone)).limit(1);
        if (existingUser.length > 0 && existingUser[0].phoneVerified) {
          return res.status(409).json({ message: "Este número ya está registrado" });
        }
      }

      // For password reset, check if phone exists
      if (type === 'password_reset') {
        const existingUser = await db.select().from(users).where(eq(users.phone, phone)).limit(1);
        if (existingUser.length === 0) {
          return res.status(404).json({ message: "No se encontró un usuario con ese número" });
        }
      }

      // Generate verification code
      const code = whatsappService.generateVerificationCode();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

      // Save verification code
      await db.insert(phoneVerificationCodes).values({
        phone,
        code,
        type,
        expiresAt,
        used: false
      });

      // Send via WhatsApp
      let sent = false;
      if (whatsappService.isConfigured()) {
        if (type === 'password_reset') {
          sent = await whatsappService.sendPasswordResetCode(phone, code);
        } else {
          sent = await whatsappService.sendVerificationCode(phone, code);
        }
      }

      if (!sent && whatsappService.isConfigured()) {
        console.error(`WhatsApp delivery failed for ${phone}`);
        return res.status(500).json({ 
          success: false, 
          message: "Error al enviar mensaje por WhatsApp. Verificá que el número sea correcto." 
        });
      }

      if (!whatsappService.isConfigured()) {
        console.log(`WhatsApp not configured. Code for ${phone}: ${code}`);
      }

      res.json({ 
        success: true, 
        message: "Código enviado por WhatsApp",
        // Only include code in development for testing
        ...(process.env.NODE_ENV === 'development' && { devCode: code })
      });
    } catch (error) {
      console.error("Error sending verification code:", error);
      res.status(500).json({ message: "Error al enviar código" });
    }
  });

  // WhatsApp verification - Verify code
  app.post("/api/auth/whatsapp/verify-code", async (req, res) => {
    try {
      const { phone, code } = req.body;
      
      if (!phone || !code) {
        return res.status(400).json({ message: "Teléfono y código requeridos" });
      }

      // Find valid verification code
      const verificationCodes = await db.select()
        .from(phoneVerificationCodes)
        .where(and(
          eq(phoneVerificationCodes.phone, phone),
          eq(phoneVerificationCodes.code, code),
          eq(phoneVerificationCodes.used, false)
        ))
        .orderBy(desc(phoneVerificationCodes.createdAt))
        .limit(1);

      if (verificationCodes.length === 0) {
        return res.status(400).json({ message: "Código inválido" });
      }

      const verification = verificationCodes[0];

      // Check if expired
      if (new Date() > verification.expiresAt) {
        return res.status(400).json({ message: "Código expirado. Solicita uno nuevo." });
      }

      // Mark code as used
      await db.update(phoneVerificationCodes)
        .set({ used: true })
        .where(eq(phoneVerificationCodes.id, verification.id));

      res.json({ 
        success: true, 
        message: "Código verificado",
        type: verification.type
      });
    } catch (error) {
      console.error("Error verifying code:", error);
      res.status(500).json({ message: "Error al verificar código" });
    }
  });

  // Email verification - Send code (using Resend)
  app.post("/api/auth/email/send-code", async (req, res) => {
    try {
      const { email, type = 'register' } = req.body;
      
      if (!email) {
        return res.status(400).json({ message: "Email requerido" });
      }

      // For registration, check if email already exists
      if (type === 'register') {
        const existingUser = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (existingUser.length > 0) {
          return res.status(409).json({ message: "Este email ya está registrado" });
        }
      }

      // For password reset, check if email exists
      if (type === 'password_reset') {
        const existingUser = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (existingUser.length === 0) {
          return res.status(404).json({ message: "No se encontró un usuario con ese email" });
        }
      }

      // Generate verification code
      const code = resendService.generateVerificationCode();
      const expiresAt = new Date(Date.now() + 10 * 60 * 1000); // 10 minutes

      // Save verification code (using phone field for email temporarily)
      await db.insert(phoneVerificationCodes).values({
        phone: email, // Using phone field for email
        code,
        type,
        expiresAt,
        used: false
      });

      // Send via Resend
      let sent = false;
      if (type === 'password_reset') {
        sent = await resendService.sendPasswordResetCode(email, code);
      } else {
        sent = await resendService.sendVerificationCode(email, code);
      }

      if (!sent) {
        console.error(`Email delivery failed for ${email}`);
        return res.status(500).json({ 
          success: false, 
          message: "Error al enviar email. Verificá que la dirección sea correcta." 
        });
      }

      res.json({ 
        success: true, 
        message: "Código enviado por email",
        // Only include code in development for testing
        ...(process.env.NODE_ENV === 'development' && { devCode: code })
      });
    } catch (error) {
      console.error("Error sending email verification code:", error);
      res.status(500).json({ message: "Error al enviar código" });
    }
  });

  // Email verification - Verify code
  app.post("/api/auth/email/verify-code", async (req, res) => {
    try {
      const { email, code } = req.body;
      
      if (!email || !code) {
        return res.status(400).json({ message: "Email y código requeridos" });
      }

      // Find valid verification code
      const verificationCodes = await db.select()
        .from(phoneVerificationCodes)
        .where(and(
          eq(phoneVerificationCodes.phone, email), // Using phone field for email
          eq(phoneVerificationCodes.code, code),
          eq(phoneVerificationCodes.used, false)
        ))
        .orderBy(desc(phoneVerificationCodes.createdAt))
        .limit(1);

      if (verificationCodes.length === 0) {
        return res.status(400).json({ message: "Código inválido" });
      }

      const verification = verificationCodes[0];

      // Check if expired
      if (new Date() > verification.expiresAt) {
        return res.status(400).json({ message: "Código expirado. Solicita uno nuevo." });
      }

      // Mark code as used
      await db.update(phoneVerificationCodes)
        .set({ used: true })
        .where(eq(phoneVerificationCodes.id, verification.id));

      res.json({ 
        success: true, 
        message: "Código verificado",
        type: verification.type
      });
    } catch (error) {
      console.error("Error verifying email code:", error);
      res.status(500).json({ message: "Error al verificar código" });
    }
  });

  // Email password reset
  app.post("/api/auth/email/reset-password", async (req, res) => {
    try {
      const { email, code, newPassword } = req.body;
      
      if (!email || !code || !newPassword) {
        return res.status(400).json({ message: "Email, código y nueva contraseña requeridos" });
      }

      if (newPassword.length < 6) {
        return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres" });
      }

      // Find and verify the code
      const verificationCodes = await db.select()
        .from(phoneVerificationCodes)
        .where(and(
          eq(phoneVerificationCodes.phone, email),
          eq(phoneVerificationCodes.code, code),
          eq(phoneVerificationCodes.type, 'password_reset'),
          eq(phoneVerificationCodes.used, false)
        ))
        .orderBy(desc(phoneVerificationCodes.createdAt))
        .limit(1);

      if (verificationCodes.length === 0) {
        return res.status(400).json({ message: "Código inválido o ya utilizado" });
      }

      const verification = verificationCodes[0];

      if (new Date() > verification.expiresAt) {
        return res.status(400).json({ message: "Código expirado. Solicita uno nuevo." });
      }

      // Find user by email
      const existingUser = await db.select().from(users).where(eq(users.email, email)).limit(1);
      if (existingUser.length === 0) {
        return res.status(404).json({ message: "Usuario no encontrado" });
      }

      // Hash new password
      const bcrypt = await import('bcryptjs');
      const hashedPassword = await bcrypt.default.hash(newPassword, 10);

      // Update password
      await db.update(users)
        .set({ password: hashedPassword })
        .where(eq(users.id, existingUser[0].id));

      // Mark code as used
      await db.update(phoneVerificationCodes)
        .set({ used: true })
        .where(eq(phoneVerificationCodes.id, verification.id));

      res.json({ 
        success: true, 
        message: "Contraseña actualizada exitosamente",
        username: existingUser[0].username
      });
    } catch (error) {
      console.error("Error resetting password:", error);
      res.status(500).json({ message: "Error al restablecer contraseña" });
    }
  });

  // Register with email (after verification)
  app.post("/api/auth/register", async (req, res) => {
    try {
      const { username, email, password, firstName, lastName, userType, phone } = req.body;
      
      if (!username || !password) {
        return res.status(400).json({ message: "Campos requeridos faltantes" });
      }

      // SECURITY: Verify email was actually verified recently (within last 30 minutes)
      if (email) {
        const recentVerification = await db.select()
          .from(phoneVerificationCodes)
          .where(and(
            eq(phoneVerificationCodes.phone, email), // Using phone field for email
            eq(phoneVerificationCodes.type, 'register'),
            eq(phoneVerificationCodes.used, true)
          ))
          .orderBy(desc(phoneVerificationCodes.createdAt))
          .limit(1);

        if (recentVerification.length === 0) {
          return res.status(400).json({ message: "Tenés que verificar tu email primero" });
        }

        // Check if verification was within last 30 minutes
        const verificationTime = recentVerification[0].createdAt;
        const thirtyMinutesAgo = new Date(Date.now() - 30 * 60 * 1000);
        if (verificationTime && verificationTime < thirtyMinutesAgo) {
          return res.status(400).json({ message: "La verificación ha expirado. Por favor verifica tu email nuevamente." });
        }
      }

      // Check if username exists
      const existingUserByUsername = await db.select().from(users).where(eq(users.username, username)).limit(1);
      if (existingUserByUsername.length > 0) {
        return res.status(409).json({ message: "El nombre de usuario ya existe" });
      }

      // Check if phone exists and is verified
      if (phone) {
        const existingUserByPhone = await db.select().from(users).where(eq(users.phone, phone)).limit(1);
        if (existingUserByPhone.length > 0 && existingUserByPhone[0].phoneVerified) {
          return res.status(409).json({ message: "Este número ya está registrado" });
        }
      }

      // Check if email exists (if provided)
      if (email) {
        const existingUserByEmail = await db.select().from(users).where(eq(users.email, email)).limit(1);
        if (existingUserByEmail.length > 0) {
          return res.status(409).json({ message: "El email ya está registrado" });
        }
      }

      // Hash password
      const bcrypt = await import('bcryptjs');
      const hashedPassword = await bcrypt.default.hash(password, 10);

      // Seguridad (PR #25): el teléfono solo se verifica vía WhatsApp OTP.
      // No guardar phone ni marcar phoneVerified en el registro clásico.
      const newUser = await db.insert(users).values({
        username,
        email: email || `${username}@users.micaa.site`,
        password: hashedPassword,
        firstName,
        lastName,
        phone: null,
        phoneVerified: false,
        role: userType === 'supplier' ? 'supplier' : 'user'
      }).returning();

      // If supplier, create supplier company entry
      if (userType === 'supplier') {
        await db.insert(supplierCompanies).values({
          userId: newUser[0].id,
          companyName: `${firstName} ${lastName}`,
          businessType: 'construction',
          isActive: true
        });
      }

      // Send welcome message via WhatsApp
      if (phone && whatsappService.isConfigured()) {
        await whatsappService.sendWelcomeMessage(phone, firstName || username);
      }

      res.json({
        success: true,
        user: {
          id: newUser[0].id,
          username: newUser[0].username,
          email: newUser[0].email,
          phone: newUser[0].phone,
          role: newUser[0].role
        }
      });
    } catch (error) {
      console.error("Registration error:", error);
      res.status(500).json({ message: "Error en el registro" });
    }
  });

  // Password reset via WhatsApp
  app.post("/api/auth/whatsapp/reset-password", async (req, res) => {
    try {
      const { phone, code, newPassword } = req.body;
      
      if (!phone || !code || !newPassword) {
        return res.status(400).json({ message: "Todos los campos son requeridos" });
      }

      if (newPassword.length < 6) {
        return res.status(400).json({ message: "La contraseña debe tener al menos 6 caracteres" });
      }

      // Find valid verification code
      const verificationCodes = await db.select()
        .from(phoneVerificationCodes)
        .where(and(
          eq(phoneVerificationCodes.phone, phone),
          eq(phoneVerificationCodes.code, code),
          eq(phoneVerificationCodes.type, 'password_reset'),
          eq(phoneVerificationCodes.used, false)
        ))
        .orderBy(desc(phoneVerificationCodes.createdAt))
        .limit(1);

      if (verificationCodes.length === 0) {
        return res.status(400).json({ message: "Código inválido" });
      }

      const verification = verificationCodes[0];

      if (new Date() > verification.expiresAt) {
        return res.status(400).json({ message: "Código expirado. Solicita uno nuevo." });
      }

      // Find user by phone
      const user = await db.select().from(users).where(eq(users.phone, phone)).limit(1);
      if (user.length === 0) {
        return res.status(404).json({ message: "Usuario no encontrado" });
      }

      // Hash new password
      const bcrypt = await import('bcryptjs');
      const hashedPassword = await bcrypt.default.hash(newPassword, 10);

      // Update password
      await db.update(users)
        .set({ password: hashedPassword })
        .where(eq(users.id, user[0].id));

      // Mark code as used
      await db.update(phoneVerificationCodes)
        .set({ used: true })
        .where(eq(phoneVerificationCodes.id, verification.id));

      res.json({ success: true, message: "Contraseña actualizada exitosamente" });
    } catch (error) {
      console.error("Password reset error:", error);
      res.status(500).json({ message: "Error al restablecer contraseña" });
    }
  });

  app.get("/api/auth/me", async (req, res) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ message: "No authorization header" });
      }

      const token = authHeader.substring(7);
      
      // Verificar token JWT
      const jwt = await import('jsonwebtoken');
      let decoded;
      try {
        decoded = jwt.default.verify(token, getJwtSecret());
      } catch (error) {
        return res.status(401).json({ message: "Invalid token" });
      }

      // Buscar usuario actual en base de datos
      const user = await db.select().from(users).where(eq(users.id, decoded.userId)).limit(1);
      
      if (user.length === 0) {
        return res.status(401).json({ message: "User not found" });
      }

      const userData = user[0];
      res.json({
        id: userData.id,
        username: userData.username,
        email: userData.email,
        firstName: userData.firstName,
        lastName: userData.lastName,
        role: userData.role,
        userType: userData.userType,
        city: userData.city,
        country: userData.country,
        phone: userData.phone ?? null,
        phoneVerified: !!userData.phoneVerified,
        planInfo: computePlan(userData),
        // JWT nuevo emitido desde la cookie de dispositivo recordado (el cliente lo guarda en localStorage)
        ...(res.locals?.micaaToken ? { token: res.locals.micaaToken } : {}),
      });
    } catch (error) {
      console.error("Auth verification error:", error);
      res.status(500).json({ message: "Authentication failed" });
    }
  });

  app.post("/api/auth/password-recovery", async (req, res) => {
    try {
      const { email } = req.body;
      
      if (!email) {
        return res.status(400).json({ message: "Email es requerido" });
      }

      // Buscar usuario por email
      const user = await db.select().from(users).where(eq(users.email, email)).limit(1);
      
      if (user.length === 0) {
        return res.status(404).json({ message: "No se encontró un usuario con ese email" });
      }

      const userData = user[0];
      
      // Generar contraseña temporal de 6 caracteres fácil de recordar
      const tempPassword = generateSimplePassword();
      // Hash de la nueva contraseña temporal
      const bcrypt = await import('bcryptjs');
      const hashedTempPassword = await bcrypt.default.hash(tempPassword, 10);
      
      // Actualizar contraseña en base de datos
      await db.update(users)
        .set({ password: hashedTempPassword })
        .where(eq(users.id, userData.id));
      
      // Enviar email con nueva contraseña temporal
      try {
        const emailServiceModule = await import('./email-service.js');
        const emailService = emailServiceModule.emailService;
        
        const emailSent = await emailService.sendPasswordRecovery(email, {
          username: userData.username,
          tempPassword: tempPassword,
          firstName: userData.firstName || userData.username,
          loginUrl: process.env.FRONTEND_URL || 'http://localhost:5000'
        });
        
        if (emailSent) {
          res.json({ 
            success: true, 
            message: "Se ha enviado una nueva contraseña temporal a tu email"
          });
        } else {
          res.json({
            success: true,
            message: "Contraseña temporal generada: " + tempPassword,
            tempPassword: tempPassword
          });
        }
      } catch (emailError) {
        console.error("Email service error:", emailError);
        res.json({
          success: true,
          message: "Contraseña temporal generada: " + tempPassword,
          tempPassword: tempPassword
        });
      }


      
    } catch (error) {
      console.error("Password recovery error:", error);
      res.status(500).json({ message: "Error interno del servidor" });
    }
  });

  // Función para generar contraseña simple de 6 caracteres
  function generateSimplePassword(): string {
    const words = ['casa', 'sol', 'mar', 'rio', 'luz', 'paz', 'red', 'azul', 'oro', 'luna'];
    const numbers = ['123', '456', '789', '101', '202', '303', '505', '606', '707', '808'];
    
    const word = words[Math.floor(Math.random() * words.length)];
    const number = numbers[Math.floor(Math.random() * numbers.length)];
    
    return word + number;
  }

  // Endpoint para cambiar contraseña del usuario autenticado
  app.post("/api/auth/change-password", async (req, res) => {
    try {
      const { currentPassword, newPassword } = req.body;
      const authHeader = req.headers.authorization;
      
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ message: "Token de autenticación requerido" });
      }
      
      const token = authHeader.substring(7);
      
      // Verificar token JWT
      const jwt = await import('jsonwebtoken');
      let decoded;
      try {
        decoded = jwt.default.verify(token, getJwtSecret());
      } catch (error) {
        return res.status(401).json({ message: "Token inválido" });
      }
      
      if (!currentPassword || !newPassword) {
        return res.status(400).json({ message: "Contraseña actual y nueva son requeridas" });
      }
      
      if (newPassword.length < 6) {
        return res.status(400).json({ message: "La nueva contraseña debe tener al menos 6 caracteres" });
      }
      
      // Buscar usuario
      const user = await db.select().from(users).where(eq(users.id, decoded.userId)).limit(1);
      
      if (user.length === 0) {
        return res.status(404).json({ message: "Usuario no encontrado" });
      }
      
      const userData = user[0];
      
      // Verificar contraseña actual
      const bcrypt = await import('bcryptjs');
      const isValidPassword = await bcrypt.default.compare(currentPassword, userData.password);
      
      if (!isValidPassword) {
        return res.status(400).json({ message: "Contraseña actual incorrecta" });
      }
      
      // Hash de la nueva contraseña
      const hashedNewPassword = await bcrypt.default.hash(newPassword, 10);
      
      // Actualizar contraseña
      await db.update(users)
        .set({ password: hashedNewPassword })
        .where(eq(users.id, userData.id));
      
      res.json({ 
        success: true, 
        message: "Contraseña actualizada exitosamente" 
      });
      
    } catch (error) {
      console.error("Change password error:", error);
      res.status(500).json({ message: "Error interno del servidor" });
    }
  });

  // Crear proyecto
  app.post("/api/projects", requireAuth, requirePro, async (req: any, res) => {
    try {
      console.log("Datos recibidos para crear proyecto:", req.body);
      
      const { startDate, ...otherData } = stripTransportFields(req.body);
      const projectData = {
        ...otherData,
        userId: req.user.id,
        startDate: startDate ? new Date(startDate) : null
      };
      
      console.log("Datos del proyecto antes de insertar:", projectData);
      
      // Insertar proyecto directamente en base de datos
      const [project] = await db.insert(projects).values(projectData).returning();
      
      // Transporte por distancia: geocodifica la dirección (Nominatim + OSRM) → extra_km
      const located = await afterProjectSaved(project.id, req.body?.transport ?? null);
      console.log("Proyecto creado exitosamente:", project.id, located?.status);
      res.status(201).json(located ? { ...project, ...located.project, transportStatus: located.status } : project);
    } catch (error) {
      console.error("Error creating project:", error);
      res.status(500).json({ message: "Failed to create project" });
    }
  });

  // Obtener proyectos del usuario autenticado
  app.get("/api/projects", requireAuth, async (req: any, res) => {
    try {
      const userProjects = await db.select()
        .from(projects)
        .where(eq(projects.userId, req.user.id))
        .orderBy(desc(projects.createdAt));
      
      res.json(userProjects);
    } catch (error) {
      console.error("Error fetching projects:", error);
      res.status(500).json({ message: "Failed to fetch projects" });
    }
  });

  // Actualizar proyecto existente
  app.put("/api/projects/:id", requireAuth, async (req: any, res) => {
    try {
      const projectId = parseInt(req.params.id);
      const userId = req.user.id;
      
      console.log("Datos recibidos para actualizar proyecto:", projectId, req.body);
      
      // Verificar que el proyecto pertenece al usuario
      const existingProject = await db.select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
        .limit(1);
      
      if (existingProject.length === 0) {
        return res.status(404).json({ message: "Proyecto no encontrado o sin permisos" });
      }
      
      const { startDate, ...otherData } = stripTransportFields(req.body);
      const updateData = {
        ...otherData,
        startDate: startDate ? new Date(startDate) : null,
        updatedAt: new Date()
      };
      
      console.log("Datos para actualizar:", updateData);
      
      const [updatedProject] = await db.update(projects)
        .set(updateData)
        .where(eq(projects.id, projectId))
        .returning();
      
      // Si cambió la dirección/ciudad: re-geocodifica y recalcula transporte de sus presupuestos
      const located = await afterProjectSaved(projectId, req.body?.transport ?? null);
      console.log("Proyecto actualizado exitosamente:", projectId, located?.status);
      res.json(located ? { ...updatedProject, ...located.project, transportStatus: located.status } : updatedProject);
    } catch (error) {
      console.error("Error updating project:", error);
      res.status(500).json({ message: "Failed to update project" });
    }
  });

  // Eliminar proyecto
  app.delete("/api/projects/:id", requireAuth, async (req: any, res) => {
    try {
      const projectId = parseInt(req.params.id);
      const userId = req.user.id;
      
      console.log("Intentando eliminar proyecto:", projectId, "para usuario:", userId);
      
      // Verificar que el proyecto pertenece al usuario
      const existingProject = await db.select()
        .from(projects)
        .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
        .limit(1);
      
      if (existingProject.length === 0) {
        console.log("Proyecto no encontrado o sin permisos:", projectId);
        return res.status(404).json({ message: "Proyecto no encontrado o sin permisos" });
      }
      
      console.log("Proyecto encontrado, procediendo a eliminar:", existingProject[0]);
      
      // Eliminar elementos de presupuesto primero (cascada)
      const projectBudgets = await db
        .select({ id: budgets.id })
        .from(budgets)
        .where(eq(budgets.projectId, projectId));
      
      console.log("Presupuestos del proyecto a eliminar:", projectBudgets);

      for (const budget of projectBudgets) {
        await db.delete(budgetItems).where(eq(budgetItems.budgetId, budget.id));
        console.log("Elementos del presupuesto eliminados:", budget.id);
      }
      
      // Eliminar presupuestos
      await db.delete(budgets).where(eq(budgets.projectId, projectId));
      console.log("Presupuestos eliminados para proyecto:", projectId);
      
      // Eliminar proyecto
      await db.delete(projects).where(eq(projects.id, projectId));
      console.log("Proyecto eliminado exitosamente:", projectId);
      
      res.json({ message: "Proyecto eliminado exitosamente" });
    } catch (error) {
      console.error("Error deleting project:", error);
      res.status(500).json({ message: "Failed to delete project" });
    }
  });

  // =====================================
  // ADMIN ROUTES - CRUD COMPLETO
  // =====================================

  // Admin middleware
  const requireAdmin = async (req: any, res: any, next: any) => {
    try {
      const authHeader = req.headers.authorization;
      if (!authHeader || !authHeader.startsWith('Bearer ')) {
        return res.status(401).json({ message: "Token de autenticación requerido" });
      }

      const token = authHeader.substring(7);
      
      // Verificar token JWT
      const jwt = await import('jsonwebtoken');
      let decoded;
      try {
        decoded = jwt.default.verify(token, getJwtSecret());
      } catch (error) {
        return res.status(401).json({ message: "Token inválido" });
      }

      // Buscar usuario
      const user = await db.select().from(users).where(eq(users.id, decoded.userId)).limit(1);
      
      if (user.length === 0) {
        return res.status(401).json({ message: "Usuario no encontrado" });
      }

      if (user[0].role !== 'admin') {
        return res.status(403).json({ message: 'Acceso denegado: Se requiere rol de administrador' });
      }

      req.user = user[0];
      next();
    } catch (error) {
      console.error("Admin middleware error:", error);
      res.status(500).json({ message: "Error de autenticación" });
    }
  };

  // Plan MICAA Pro (freemium): catálogo con candado, solicitud y activación admin
  registerPlanRoutes(app, requireAuth as any, requireAdmin);

  // Lista "por investigar" (solo admin, solo lectura): materiales cuyo precio es rebasado y no verificado.
  // GET /api/admin/materials/to-research?status=por_investigar|sin_precio|verificado|anclado_red|cotizacion_reciente|all&format=csv
  app.get("/api/admin/materials/to-research", requireAdmin, async (req, res) => {
    try {
      const rows = await listMaterialResearchStatus();
      const summary = summarizeResearch(rows);
      const st = typeof req.query.status === "string" ? req.query.status : "";
      const pick = st === "all" ? rows : st ? rows.filter((r) => r.status === st) : rows.filter((r) => r.status === "por_investigar" || r.status === "sin_precio");
      if (req.query.format === "csv") {
        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        return res.send(researchToCsv(pick));
      }
      res.json({ ...summary, items: pick });
    } catch (error) {
      console.error("Error to-research:", error);
      res.status(500).json({ message: "Failed to compute to-research list" });
    }
  });

  // CRUD MATERIALES - ADMIN
  app.get("/api/admin/materials", requireAdmin, async (req, res) => {
    try {
      const { search, category, limit = '100' } = req.query;
      
      let materialsQuery = db.select().from(materials);
      
      if (search && typeof search === 'string') {
        materialsQuery = materialsQuery.where(like(materials.name, `%${search}%`));
      }
      
      if (category && typeof category === 'string') {
        materialsQuery = materialsQuery.where(eq(materials.categoryId, parseInt(category)));
      }
      
      const materialsData = await materialsQuery.limit(parseInt(limit as string));
      const categories = await db.select().from(materialCategories).orderBy(asc(materialCategories.name));
      
      const materialsWithCategories = materialsData.map(material => {
        const category = categories.find(c => c.id === material.categoryId);
        return {
          ...material,
          category: category || { id: 0, name: 'Sin Categoría' }
        };
      });
      
      res.json(materialsWithCategories);
    } catch (error) {
      console.error("Error fetching admin materials:", error);
      res.status(500).json({ message: "Failed to fetch materials" });
    }
  });

  app.post("/api/admin/materials", requireAdmin, async (req, res) => {
    try {
      const { name, unit, price, categoryId } = req.body;
      
      if (!name || !unit || !price || !categoryId) {
        return res.status(400).json({ message: "Todos los campos son requeridos" });
      }

      const newMaterial = await db.insert(materials).values({
        name,
        unit,
        price: parseFloat(price),
        categoryId: parseInt(categoryId)
      }).returning();

      res.status(201).json(newMaterial[0]);
    } catch (error) {
      console.error("Error creating material:", error);
      res.status(500).json({ message: "Failed to create material" });
    }
  });

  app.put("/api/admin/materials/:id", requireAdmin, async (req, res) => {
    try {
      const materialId = parseInt(req.params.id);
      const { name, unit, price, categoryId } = req.body;
      
      const updatedMaterial = await db.update(materials)
        .set({
          name,
          unit,
          price: parseFloat(price),
          categoryId: parseInt(categoryId)
        })
        .where(eq(materials.id, materialId))
        .returning();

      if (updatedMaterial.length === 0) {
        return res.status(404).json({ message: "Material no encontrado" });
      }

      res.json(updatedMaterial[0]);
    } catch (error) {
      console.error("Error updating material:", error);
      res.status(500).json({ message: "Failed to update material" });
    }
  });

  app.delete("/api/admin/materials/:id", requireAdmin, async (req, res) => {
    try {
      const materialId = parseInt(req.params.id);
      
      const deletedMaterial = await db.delete(materials)
        .where(eq(materials.id, materialId))
        .returning();

      if (deletedMaterial.length === 0) {
        return res.status(404).json({ message: "Material no encontrado" });
      }

      res.json({ message: "Material eliminado exitosamente" });
    } catch (error) {
      console.error("Error deleting material:", error);
      res.status(500).json({ message: "Failed to delete material" });
    }
  });

  // CRUD ANUNCIOS - ADMIN
  app.get("/api/admin/advertisements", requireAdmin, async (req, res) => {
    try {
      const advertisements = await db
        .select({
          id: companyAdvertisements.id,
          supplierId: companyAdvertisements.supplierId,
          title: companyAdvertisements.title,
          description: companyAdvertisements.description,
          imageUrl: companyAdvertisements.imageUrl,
          linkUrl: companyAdvertisements.linkUrl,
          startDate: companyAdvertisements.startDate,
          endDate: companyAdvertisements.endDate,
          isActive: companyAdvertisements.isActive,
          viewCount: companyAdvertisements.viewCount,
          clickCount: companyAdvertisements.clickCount,
          createdAt: companyAdvertisements.createdAt,
          supplier: {
            id: supplierCompanies.id,
            companyName: supplierCompanies.companyName,
          }
        })
        .from(companyAdvertisements)
        .leftJoin(supplierCompanies, eq(companyAdvertisements.supplierId, supplierCompanies.id))
        .orderBy(desc(companyAdvertisements.createdAt));

      res.json(advertisements);
    } catch (error) {
      console.error("Error fetching advertisements:", error);
      res.status(500).json({ message: "Failed to fetch advertisements" });
    }
  });

  app.post("/api/admin/advertisements", requireAdmin, async (req, res) => {
    try {
      const { supplierId, title, description, imageUrl, linkUrl, startDate, endDate, isActive } = req.body;
      
      if (!supplierId || !title || !description) {
        return res.status(400).json({ message: "Campos requeridos faltantes" });
      }

      const newAd = await db.insert(companyAdvertisements).values({
        supplierId: parseInt(supplierId),
        title,
        description,
        imageUrl,
        linkUrl,
        startDate: startDate ? new Date(startDate) : null,
        endDate: endDate ? new Date(endDate) : null,
        isActive: isActive || true,
        viewCount: 0,
        clickCount: 0
      }).returning();

      res.status(201).json(newAd[0]);
    } catch (error) {
      console.error("Error creating advertisement:", error);
      res.status(500).json({ message: "Failed to create advertisement" });
    }
  });

  app.put("/api/admin/advertisements/:id", requireAdmin, async (req, res) => {
    try {
      const adId = parseInt(req.params.id);
      const { supplierId, title, description, imageUrl, linkUrl, startDate, endDate, isActive } = req.body;
      
      const updatedAd = await db.update(companyAdvertisements)
        .set({
          supplierId: parseInt(supplierId),
          title,
          description,
          imageUrl,
          linkUrl,
          startDate: startDate ? new Date(startDate) : null,
          endDate: endDate ? new Date(endDate) : null,
          isActive
        })
        .where(eq(companyAdvertisements.id, adId))
        .returning();

      if (updatedAd.length === 0) {
        return res.status(404).json({ message: "Anuncio no encontrado" });
      }

      res.json(updatedAd[0]);
    } catch (error) {
      console.error("Error updating advertisement:", error);
      res.status(500).json({ message: "Failed to update advertisement" });
    }
  });

  app.delete("/api/admin/advertisements/:id", requireAdmin, async (req, res) => {
    try {
      const adId = parseInt(req.params.id);
      
      const deletedAd = await db.delete(companyAdvertisements)
        .where(eq(companyAdvertisements.id, adId))
        .returning();

      if (deletedAd.length === 0) {
        return res.status(404).json({ message: "Anuncio no encontrado" });
      }

      res.json({ message: "Anuncio eliminado exitosamente" });
    } catch (error) {
      console.error("Error deleting advertisement:", error);
      res.status(500).json({ message: "Failed to delete advertisement" });
    }
  });

  // CRUD USUARIOS - ADMIN
  app.get("/api/admin/users", requireAdmin, async (req, res) => {
    try {
      const allUsers = await db.select().from(users).orderBy(desc(users.createdAt));
      res.json(allUsers.map(({ password, ...safe }) => safe));
    } catch (error) {
      console.error("Error fetching users:", error);
      res.status(500).json({ message: "Failed to fetch users" });
    }
  });

  app.put("/api/admin/users/:id", requireAdmin, async (req, res) => {
    try {
      const userId = parseInt(req.params.id);
      const { role, isActive } = req.body;
      
      const updatedUser = await db.update(users)
        .set({
          role,
          isActive
        })
        .where(eq(users.id, userId))
        .returning();

      if (updatedUser.length === 0) {
        return res.status(404).json({ message: "Usuario no encontrado" });
      }

      const { password: _pw, ...safeUpdatedUser } = updatedUser[0];
      res.json(safeUpdatedUser);
    } catch (error) {
      console.error("Error updating user:", error);
      res.status(500).json({ message: "Failed to update user" });
    }
  });

  app.delete("/api/admin/users/:id", requireAdmin, async (req, res) => {
    try {
      const userId = parseInt(req.params.id);
      
      const deletedUser = await db.delete(users)
        .where(eq(users.id, userId))
        .returning();

      if (deletedUser.length === 0) {
        return res.status(404).json({ message: "Usuario no encontrado" });
      }

      res.json({ message: "Usuario eliminado exitosamente" });
    } catch (error) {
      console.error("Error deleting user:", error);
      res.status(500).json({ message: "Failed to delete user" });
    }
  });

  // CRUD EMPRESAS PROVEEDORAS - ADMIN
  app.get("/api/admin/suppliers", requireAdmin, async (req, res) => {
    try {
      const suppliers = await db
        .select()
        .from(supplierCompanies)
        .orderBy(desc(supplierCompanies.createdAt));

      // Get user data separately for each supplier
      const suppliersWithUsers = await Promise.all(
        suppliers.map(async (supplier) => {
          let userData = null;
          if (supplier.userId) {
            const user = await db.select().from(users).where(eq(users.id, supplier.userId)).limit(1);
            if (user.length > 0) {
              userData = {
                id: user[0].id,
                username: user[0].username,
                email: user[0].email,
                role: user[0].role
              };
            }
          }
          return {
            ...supplier,
            user: userData
          };
        })
      );

      res.json(suppliersWithUsers);
    } catch (error) {
      console.error("Error fetching suppliers:", error);
      res.status(500).json({ message: "Failed to fetch suppliers" });
    }
  });

  app.put("/api/admin/suppliers/:id", requireAdmin, async (req, res) => {
    try {
      const supplierId = parseInt(req.params.id);
      const { companyName, businessType, phone, email, address, isActive, isFeatured, featuredUntil, adPlan } = req.body;
      
      const patch: Record<string, unknown> = {
          companyName,
          businessType,
          phone,
          email,
          address,
          isActive
      };
      if (typeof isFeatured === "boolean") {
        patch.isFeatured = isFeatured;
        patch.adPlan = adPlan ?? (isFeatured ? "destacado" : null);
        if (featuredUntil) patch.featuredUntil = new Date(featuredUntil);
        if (!isFeatured) { patch.featuredUntil = null; patch.adPlan = null; }
      } else if (featuredUntil !== undefined) {
        patch.featuredUntil = featuredUntil ? new Date(featuredUntil) : null;
      }
      if (adPlan !== undefined && typeof isFeatured !== "boolean") patch.adPlan = adPlan;

      const updatedSupplier = await db.update(supplierCompanies)
        .set(patch as any)
        .where(eq(supplierCompanies.id, supplierId))
        .returning();

      if (updatedSupplier.length === 0) {
        return res.status(404).json({ message: "Proveedor no encontrado" });
      }

      res.json(updatedSupplier[0]);
    } catch (error) {
      console.error("Error updating supplier:", error);
      res.status(500).json({ message: "Failed to update supplier" });
    }
  });

  app.patch("/api/admin/suppliers/:id/featured", requireAdmin, setSupplierFeatured);
  registerCompanyClaimAdminRoutes(app, requireAdmin);
  registerAnalyticsRoutes(app, requireAdmin);

  app.delete("/api/admin/suppliers/:id", requireAdmin, async (req, res) => {
    try {
      const supplierId = parseInt(req.params.id);
      
      // Primero eliminar anuncios asociados
      await db.delete(companyAdvertisements)
        .where(eq(companyAdvertisements.supplierId, supplierId));
      
      // Luego eliminar el proveedor
      const deletedSupplier = await db.delete(supplierCompanies)
        .where(eq(supplierCompanies.id, supplierId))
        .returning();

      if (deletedSupplier.length === 0) {
        return res.status(404).json({ message: "Proveedor no encontrado" });
      }

      res.json({ message: "Proveedor eliminado exitosamente" });
    } catch (error) {
      console.error("Error deleting supplier:", error);
      res.status(500).json({ message: "Failed to delete supplier" });
    }
  });

  // GESTIÓN DE PRECIOS GLOBALES - ADMIN
  app.put("/api/admin/materials/:id/price", requireAdmin, async (req: any, res) => {
    try {
      console.log("=== ADMIN PRICE UPDATE REQUEST ===");
      console.log("Material ID:", req.params.id);
      console.log("Request body:", req.body);
      console.log("User:", req.user?.username, "Role:", req.user?.role);
      
      const materialId = parseInt(req.params.id);
      const { price } = req.body;
      
      if (!price || price <= 0) {
        console.log("Invalid price provided:", price);
        return res.status(400).json({ message: "Precio inválido" });
      }

      console.log("Updating material", materialId, "to price", price);
      const updatedMaterial = await db.update(materials)
        .set({ price: parseFloat(price) })
        .where(eq(materials.id, materialId))
        .returning();

      if (updatedMaterial.length === 0) {
        console.log("Material not found:", materialId);
        return res.status(404).json({ message: "Material no encontrado" });
      }

      console.log("Material updated successfully:", updatedMaterial[0]);
      res.json(updatedMaterial[0]);
    } catch (error) {
      console.error("Error updating material price:", error);
      res.status(500).json({ message: "Failed to update material price" });
    }
  });

  // NUEVA RUTA ALTERNATIVA PARA ACTUALIZAR PRECIOS
  app.post("/api/admin/update-material-price", requireAdmin, async (req: any, res) => {
    try {
      console.log("=== NUEVA RUTA PARA ACTUALIZAR PRECIO ===");
      console.log("Request body:", req.body);
      console.log("User:", req.user?.username, "Role:", req.user?.role);
      
      const { materialId, price } = req.body;
      
      if (!materialId || !price || price <= 0) {
        console.log("Invalid data provided:", { materialId, price });
        return res.status(400).json({ message: "Datos inválidos" });
      }

      console.log("Updating material", materialId, "to price", price);
      const updatedMaterial = await db.update(materials)
        .set({ price: parseFloat(price) })
        .where(eq(materials.id, parseInt(materialId)))
        .returning();

      if (updatedMaterial.length === 0) {
        console.log("Material not found:", materialId);
        return res.status(404).json({ message: "Material no encontrado" });
      }

      console.log("Material updated successfully:", updatedMaterial[0]);
      res.json({ 
        success: true,
        material: updatedMaterial[0],
        message: "Precio actualizado exitosamente" 
      });
    } catch (error) {
      console.error("Error updating material price:", error);
      res.status(500).json({ message: "Error interno del servidor" });
    }
  });

  app.post("/api/admin/bulk-price-update", requireAdmin, async (req, res) => {
    try {
      // DESHABILITADO (2026-10-06): multiplicaba materials.price de filas existentes (destructivo,
      // acumulativo y fuera de la base MICAA curada). Usar rebase TC/UFV (shared/pricing.ts) o
      // edición puntual por material. Ver PR "transporte por distancia".
      return res.status(410).json({ message: "Ajuste masivo de precios deshabilitado: ya no se reescribe materials.price. Usa el rebase TC/UFV o edita materiales puntualmente." });
      const { adjustmentFactor, categoryId } = req.body;
      
      if (!adjustmentFactor || adjustmentFactor <= 0) {
        return res.status(400).json({ message: "Factor de ajuste inválido" });
      }

      let updateQuery = db.update(materials)
        .set({ price: sql`${materials.price} * ${adjustmentFactor}` });

      if (categoryId) {
        updateQuery = updateQuery.where(eq(materials.categoryId, parseInt(categoryId)));
      }

      const result = await updateQuery.returning();

      res.json({ 
        message: "Precios actualizados exitosamente", 
        updatedMaterials: result.length 
      });
    } catch (error) {
      console.error("Error bulk updating prices:", error);
      res.status(500).json({ message: "Failed to update prices" });
    }
  });

  // PRICE SETTINGS ROUTES
  // Get current price settings
  app.get("/api/price-settings", async (req, res) => {
    try {
      const settings = await db.select().from(priceSettings).orderBy(desc(priceSettings.lastUpdated)).limit(1);
      
      if (settings.length === 0) {
        // Create default settings if none exist
        const defaultSettings = await db.insert(priceSettings).values({
          usdExchangeRate: "6.96",
          inflationFactor: "1.0000",
          globalAdjustmentFactor: "1.0000",
          updatedBy: "Sistema"
        }).returning();
        
        res.json(defaultSettings[0]);
      } else {
        res.json(settings[0]);
      }
    } catch (error) {
      console.error("Error fetching price settings:", error);
      res.status(500).json({ message: "Failed to fetch price settings" });
    }
  });

  // Update price settings
  app.put("/api/price-settings", requireAdmin, async (req: any, res) => {
    try {
      const { usdExchangeRate, inflationFactor, globalAdjustmentFactor, updatedBy } = req.body;
      
      console.log("=== UPDATING PRICE SETTINGS ===");
      console.log("Request body:", req.body);
      console.log("User:", req.user?.username);

      // Get current settings or create default
      const currentSettings = await db.select().from(priceSettings).orderBy(desc(priceSettings.lastUpdated)).limit(1);
      
      let updatedSettings;
      if (currentSettings.length === 0) {
        // Insert new settings
        updatedSettings = await db.insert(priceSettings).values({
          usdExchangeRate: usdExchangeRate || "6.96",
          inflationFactor: inflationFactor || "1.0000",
          globalAdjustmentFactor: globalAdjustmentFactor || "1.0000",
          updatedBy: updatedBy || req.user?.username || "Usuario"
        }).returning();
      } else {
        // Update existing settings
        const updateData: any = {
          lastUpdated: new Date(),
          updatedBy: updatedBy || req.user?.username || "Usuario"
        };
        
        if (usdExchangeRate !== undefined) updateData.usdExchangeRate = usdExchangeRate;
        if (inflationFactor !== undefined) updateData.inflationFactor = inflationFactor;
        if (globalAdjustmentFactor !== undefined) updateData.globalAdjustmentFactor = globalAdjustmentFactor;
        
        updatedSettings = await db.update(priceSettings)
          .set(updateData)
          .where(eq(priceSettings.id, currentSettings[0].id))
          .returning();
      }

      console.log("Settings updated successfully:", updatedSettings[0]);
      res.json(updatedSettings[0]);
    } catch (error) {
      console.error("Error updating price settings:", error);
      res.status(500).json({ message: "Failed to update price settings" });
    }
  });

  // Apply global price adjustment to all materials
  app.post("/api/apply-price-adjustment", requireAdmin, async (req: any, res) => {
    try {
      // DESHABILITADO (2026-10-06): reescribía materials.price × factor en TODAS las filas
      // (ya se aplicó ×1.30 una vez en 2025-08). La base MICAA se deriva de rebased_price/rebase
      // TC-UFV; multiplicar rebased_price también destruiría la curación. Se devuelve 410.
      return res.status(410).json({ message: "Ajuste global deshabilitado: reescribía materials.price de todos los materiales. La base MICAA se ajusta por rebase TC/UFV (shared/pricing.ts)." });
      const { factor, updatedBy } = req.body;
      
      console.log("=== APPLYING GLOBAL PRICE ADJUSTMENT ===");
      console.log("Factor:", factor, "Updated by:", updatedBy);
      
      if (!factor || factor <= 0) {
        return res.status(400).json({ message: "Factor de ajuste inválido" });
      }

      // Apply adjustment to all materials
      const updatedMaterials = await db.update(materials)
        .set({ 
          price: sql`${materials.price} * ${factor}`,
          updatedAt: new Date()
        })
        .returning();

      // Update the global adjustment factor in settings
      const currentSettings = await db.select().from(priceSettings).orderBy(desc(priceSettings.lastUpdated)).limit(1);
      
      if (currentSettings.length > 0) {
        await db.update(priceSettings)
          .set({
            globalAdjustmentFactor: factor.toString(),
            lastUpdated: new Date(),
            updatedBy: updatedBy || req.user?.username || "Usuario"
          })
          .where(eq(priceSettings.id, currentSettings[0].id));
      }

      console.log(`Applied factor ${factor} to ${updatedMaterials.length} materials`);
      res.json({ 
        affectedMaterials: updatedMaterials.length,
        factor: factor,
        message: "Ajuste global aplicado exitosamente"
      });
    } catch (error) {
      console.error("Error applying price adjustment:", error);
      res.status(500).json({ message: "Failed to apply price adjustment" });
    }
  });

  // IMAGE UPLOAD ROUTE FOR ADMIN ADVERTISEMENTS
  const multer = await import('multer');
  const path = await import('path');
  const fs = await import('fs');

  // Create uploads directory if it doesn't exist
  const uploadsDir = path.default.join(process.cwd(), 'uploads');
  if (!fs.default.existsSync(uploadsDir)) {
    fs.default.mkdirSync(uploadsDir, { recursive: true });
  }

  // Configure multer for image uploads
  const multerStorage = multer.default.diskStorage({
    destination: (req, file, cb) => {
      cb(null, uploadsDir);
    },
    filename: (req, file, cb) => {
      const timestamp = Date.now();
      const ext = path.default.extname(file.originalname);
      const filename = `admin-ad-${timestamp}${ext}`;
      cb(null, filename);
    }
  });

  const upload = multer.default({
    storage: multerStorage,
    limits: {
      fileSize: 5 * 1024 * 1024, // 5MB limit
    },
    fileFilter: (req, file, cb) => {
      const allowedTypes = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
      if (allowedTypes.includes(file.mimetype)) {
        cb(null, true);
      } else {
        cb(new Error('Tipo de archivo no permitido. Solo se permiten imágenes.'), false);
      }
    }
  });

  // Admin image upload route
  app.post("/api/admin/advertisements/upload-image", requireAdmin, upload.single('image'), async (req, res) => {
    try {
      if (!req.file) {
        return res.status(400).json({ message: "No se proporcionó archivo de imagen" });
      }

      const imagePath = `/uploads/${req.file.filename}`;
      
      console.log(`Image uploaded successfully: ${imagePath}`);
      
      res.json({ 
        imagePath,
        message: "Imagen subida exitosamente"
      });
    } catch (error) {
      console.error("Error uploading admin advertisement image:", error);
      res.status(500).json({ message: "Error al subir la imagen" });
    }
  });

  // Serve uploaded files statically
  app.use('/uploads', (await import('express')).static(uploadsDir));

  // BULK EMAIL ROUTES FOR ADMIN
  const { bulkEmailService } = await import('./email-bulk-service');

  // Crear trabajo de envío masivo
  app.post("/api/admin/bulk-email", requireAdmin, async (req, res) => {
    try {
      const { template, customSubject } = req.body;
      
      if (!['password_update', 'advertisement_reminder', 'data_update'].includes(template)) {
        return res.status(400).json({ message: "Template inválido" });
      }

      const jobId = await bulkEmailService.createBulkEmailJob(template, customSubject);
      
      res.json({ 
        jobId,
        message: "Trabajo de envío masivo creado exitosamente",
        note: "Se han enviado emails de prueba a domarquez@yahoo.com y grupoeclipsew@gmail.com. Los emails masivos se enviarán con pausas de 5 minutos entre cada uno para evitar problemas de spam"
      });
    } catch (error) {
      console.error("Error creating bulk email job:", error);
      res.status(500).json({ message: "Error al crear trabajo de envío masivo" });
    }
  });

  // Enviar solo emails de prueba
  app.post("/api/admin/bulk-email/test", requireAdmin, async (req, res) => {
    try {
      const { template, customSubject } = req.body;
      
      if (!['password_update', 'advertisement_reminder', 'data_update'].includes(template)) {
        return res.status(400).json({ message: "Template inválido" });
      }

      let subject = '';
      switch (template) {
        case 'password_update':
          subject = 'MICAA - Actualiza tu contraseña y accede a nuevas funcionalidades';
          break;
        case 'advertisement_reminder':
          subject = 'MICAA - Promociona tu empresa con nuestro sistema de publicidad';
          break;
        case 'data_update':
          subject = 'MICAA - Actualiza los datos de tu empresa';
          break;
      }

      await bulkEmailService.sendTestEmails(template, customSubject || subject);
      
      res.json({ 
        message: "Emails de prueba enviados exitosamente",
        recipients: ["domarquez@yahoo.com", "grupoeclipsew@gmail.com"]
      });
    } catch (error) {
      console.error("Error sending test emails:", error);
      res.status(500).json({ message: "Error al enviar emails de prueba" });
    }
  });

  // Obtener estado de trabajo
  app.get("/api/admin/bulk-email/:jobId", requireAdmin, async (req, res) => {
    try {
      const jobId = req.params.jobId;
      const job = bulkEmailService.getJobStatus(jobId);
      
      if (!job) {
        return res.status(404).json({ message: "Trabajo no encontrado" });
      }
      
      res.json(job);
    } catch (error) {
      console.error("Error getting job status:", error);
      res.status(500).json({ message: "Error al obtener estado del trabajo" });
    }
  });

  // Obtener todos los trabajos
  app.get("/api/admin/bulk-email", requireAdmin, async (req, res) => {
    try {
      const jobs = bulkEmailService.getAllJobs();
      res.json(jobs);
    } catch (error) {
      console.error("Error getting all jobs:", error);
      res.status(500).json({ message: "Error al obtener trabajos" });
    }
  });

  // ADMIN ACTIVITY MANAGEMENT ENDPOINTS
  
  // Update activity phase
  app.put("/api/admin/activities/:id/phase", requireAdmin, async (req, res) => {
    try {
      const activityId = parseInt(req.params.id);
      const { phaseId } = req.body;
      
      if (!phaseId || isNaN(parseInt(phaseId))) {
        return res.status(400).json({ message: "ID de fase inválido" });
      }

      const updatedActivity = await db.update(activities)
        .set({ phaseId: parseInt(phaseId) })
        .where(eq(activities.id, activityId))
        .returning();

      if (updatedActivity.length === 0) {
        return res.status(404).json({ message: "Actividad no encontrada" });
      }

      res.json(updatedActivity[0]);
    } catch (error) {
      console.error("Error updating activity phase:", error);
      res.status(500).json({ message: "Error al actualizar fase de actividad" });
    }
  });

  // Bulk move activities
  app.post("/api/admin/activities/bulk-move", requireAdmin, async (req, res) => {
    try {
      const { fromPhaseId, toPhaseId, keyword } = req.body;
      
      if (!fromPhaseId || !toPhaseId || !keyword) {
        return res.status(400).json({ message: "Todos los campos son requeridos" });
      }

      const result = await db
        .update(activities)
        .set({ phaseId: parseInt(toPhaseId) })
        .where(and(
          eq(activities.phaseId, parseInt(fromPhaseId)),
          like(activities.name, `%${keyword}%`)
        ))
        .returning({ id: activities.id });

      res.json({ 
        count: result.length,
        message: `Se movieron ${result.length} actividades de la fase ${fromPhaseId} a la fase ${toPhaseId}`
      });
    } catch (error) {
      console.error("Error bulk moving activities:", error);
      res.status(500).json({ message: "Error al mover actividades masivamente" });
    }
  });

  // Obtener lista de empresas para preview
  app.get("/api/admin/bulk-email-preview", requireAdmin, async (req, res) => {
    try {
      const companies = await bulkEmailService.getSupplierCompaniesForBulkEmail();
      res.json({
        totalCompanies: companies.length,
        companies: companies.slice(0, 10), // Solo primeras 10 para preview
        estimatedTime: `${Math.ceil(companies.length * 5)} minutos aproximadamente`
      });
    } catch (error) {
      console.error("Error getting companies preview:", error);
      res.status(500).json({ message: "Error al obtener preview de empresas" });
    }
  });

  // APU en vivo + overrides de precio por proyecto / ítem (server/apu-routes.ts)
  registerApuRoutes(app, requireAuth as any);
  // Integración solo lectura con la página de casas prefabricadas (token PREFAB_INTEGRATION_TOKEN)
  registerPrefabIntegrationRoutes(app);
  registerProjectTemplateRoutes(app, requireAuth as any);
  // Transporte y movilización por distancia (server/transport.ts)
  registerTransportRoutes(app, requireAuth as any);

  // BUDGETS ENDPOINTS
  
  // Create budget

  // Ownership helpers for budgets / budget items (IDOR protection)
  async function assertBudgetOwnedByUser(budgetId: number, userId: number) {
    const row = await db
      .select({ id: budgets.id })
      .from(budgets)
      .innerJoin(projects, eq(budgets.projectId, projects.id))
      .where(and(eq(budgets.id, budgetId), eq(projects.userId, userId)))
      .limit(1);
    return row.length > 0 ? row[0] : null;
  }

  async function assertProjectOwnedByUser(projectId: number, userId: number) {
    const row = await db
      .select()
      .from(projects)
      .where(and(eq(projects.id, projectId), eq(projects.userId, userId)))
      .limit(1);
    return row.length > 0 ? row[0] : null;
  }

  async function assertBudgetItemOwnedByUser(itemId: number, userId: number) {
    const row = await db
      .select({ id: budgetItems.id, budgetId: budgetItems.budgetId })
      .from(budgetItems)
      .innerJoin(budgets, eq(budgetItems.budgetId, budgets.id))
      .innerJoin(projects, eq(budgets.projectId, projects.id))
      .where(and(eq(budgetItems.id, itemId), eq(projects.userId, userId)))
      .limit(1);
    return row.length > 0 ? row[0] : null;
  }

  app.post("/api/budgets", requireAuth, requireProOrOwnBudget, async (req, res) => {
    try {
      const { projectId, phaseId, total, status } = req.body;
      const userId = (req as any).user.id;
      
      if (!projectId || total === undefined || total === null || total === "") {
        return res.status(400).json({ message: "Datos incompletos para crear presupuesto" });
      }

      const project = await assertProjectOwnedByUser(parseInt(projectId), userId);
      if (!project) {
        return res.status(404).json({ message: "Proyecto no encontrado" });
      }

      const budget = await dbStorage.createBudget({
        projectId: parseInt(projectId),
        phaseId: phaseId ? parseInt(phaseId) : null,
        total: parseFloat(total),
        status: status || "active"
      });

      res.status(201).json(budget);
    } catch (error) {
      console.error("Error creating budget:", error);
      res.status(500).json({ message: "Error al crear presupuesto" });
    }
  });

  // Get budgets by user
  app.get("/api/budgets", requireAuth, async (req, res) => {
    try {
      const userId = (req as any).user.id;
      const budgets = await dbStorage.getBudgetsByUserId(userId);
      res.json(budgets);
    } catch (error) {
      console.error("Error getting budgets:", error);
      res.status(500).json({ message: "Error al obtener presupuestos" });
    }
  });

  // Get specific budget with items and project details
  app.get("/api/budgets/:id", requireAuth, async (req, res) => {
    try {
      const budgetId = parseInt(req.params.id);
      const userId = (req as any).user.id;
      
      // Get budget with project details
      const budget = await db
        .select()
        .from(budgets)
        .leftJoin(projects, eq(budgets.projectId, projects.id))
        .leftJoin(constructionPhases, eq(budgets.phaseId, constructionPhases.id))
        .where(and(eq(budgets.id, budgetId), eq(projects.userId, userId)))
        .limit(1);
      
      if (budget.length === 0) {
        return res.status(404).json({ message: "Presupuesto no encontrado" });
      }
      
      // Get budget items with activity details
      const items = await db
        .select()
        .from(budgetItems)
        .leftJoin(activities, eq(budgetItems.activityId, activities.id))
        .leftJoin(constructionPhases, eq(activities.phaseId, constructionPhases.id))
        .where(eq(budgetItems.budgetId, budgetId));
      
      // Autoreparar ítems con P.U.>0 y subtotal≈0 (sin overwrite masivo: solo filas inconsistentes).
      // Backup en log antes de escribir; luego recomputeBudgetTotal.
      const healedItems = [];
      for (const row of items) {
        const bi = row.budget_items;
        const q = Number(bi.quantity);
        const pu = Number(bi.unitPrice);
        const st = Number(bi.subtotal);
        const computed = (Number.isFinite(q) && Number.isFinite(pu)) ? Math.round(q * pu * 100) / 100 : 0;
        if (
          Number.isFinite(st) && Math.abs(st) <= 0.0005 &&
          Number.isFinite(computed) && computed >= 0.01
        ) {
          const backup = {
            id: bi.id,
            budgetId,
            quantity: bi.quantity,
            unitPrice: bi.unitPrice,
            subtotalBefore: bi.subtotal,
            subtotalAfter: String(computed),
            at: new Date().toISOString(),
          };
          console.warn("[budget-item-subtotal-heal] backup", JSON.stringify(backup));
          await db
            .update(budgetItems)
            .set({ subtotal: String(computed) })
            .where(eq(budgetItems.id, bi.id));
          healedItems.push({ ...bi, subtotal: String(computed) });
        } else {
          healedItems.push(bi);
        }
      }
      if (healedItems.some((h, i) => String(h.subtotal) !== String(items[i].budget_items.subtotal))) {
        try {
          await recomputeBudgetTotal(budgetId);
        } catch (e) {
          console.warn("[budget-item-subtotal-heal] recompute failed", budgetId, (e as any)?.message);
        }
        // Releer presupuesto + ítems tras heal para devolver total actualizado
        const refreshed = await db
          .select()
          .from(budgets)
          .leftJoin(projects, eq(budgets.projectId, projects.id))
          .leftJoin(constructionPhases, eq(budgets.phaseId, constructionPhases.id))
          .where(and(eq(budgets.id, budgetId), eq(projects.userId, userId)))
          .limit(1);
        const refreshedItems = await db
          .select()
          .from(budgetItems)
          .leftJoin(activities, eq(budgetItems.activityId, activities.id))
          .leftJoin(constructionPhases, eq(activities.phaseId, constructionPhases.id))
          .where(eq(budgetItems.budgetId, budgetId));
        if (refreshed.length > 0) {
          return res.json({
            ...refreshed[0].budgets,
            project: refreshed[0].projects!,
            phase: refreshed[0].construction_phases,
            items: refreshedItems.map(item => ({
              ...item.budget_items,
              activity: item.activities ? {
                ...item.activities,
                phase: item.construction_phases
              } : null
            })),
            _healedSubtotals: true,
          });
        }
      }

      const budgetData = {
        ...budget[0].budgets,
        project: budget[0].projects!,
        phase: budget[0].construction_phases,
        items: items.map(item => ({
          ...item.budget_items,
          activity: item.activities ? {
            ...item.activities,
            phase: item.construction_phases
          } : null
        }))
      };
      
      res.json(budgetData);
    } catch (error) {
      console.error("Error getting budget details:", error);
      res.status(500).json({ message: "Error al obtener detalles del presupuesto" });
    }
  });

  // Update budget
  app.put("/api/budgets/:id", requireAuth, async (req, res) => {
    try {
      const budgetId = parseInt(req.params.id);
      const userId = (req as any).user.id;
      const updateData = req.body;

      const owned = await assertBudgetOwnedByUser(budgetId, userId);
      if (!owned) {
        return res.status(404).json({ message: "Presupuesto no encontrado" });
      }

      const { transportCost: _tc, transportSnapshot: _ts, ...safeUpdate } = updateData || {};
      await dbStorage.updateBudget(budgetId, safeUpdate);
      // total = Σ ítems + transporte (servidor); el total enviado por el cliente es solo provisional
      const [{ n }] = (await db.execute(sql`SELECT count(*)::int AS n FROM budget_items WHERE budget_id = ${budgetId}`) as any).rows;
      if (n > 0) await recomputeBudgetTotal(budgetId);
      const [updatedBudget] = await db.select().from(budgets).where(eq(budgets.id, budgetId)).limit(1);
      res.json(updatedBudget);
    } catch (error) {
      console.error("Error updating budget:", error);
      res.status(500).json({ message: "Error al actualizar presupuesto" });
    }
  });

  // Delete budget
  app.delete("/api/budgets/:id", requireAuth, async (req, res) => {
    try {
      const budgetId = parseInt(req.params.id);
      const userId = (req as any).user.id;

      const owned = await assertBudgetOwnedByUser(budgetId, userId);
      if (!owned) {
        return res.status(404).json({ message: "Presupuesto no encontrado" });
      }

      await dbStorage.deleteBudget(budgetId);
      res.json({ message: "Presupuesto eliminado exitosamente" });
    } catch (error) {
      console.error("Error deleting budget:", error);
      res.status(500).json({ message: "Error al eliminar presupuesto" });
    }
  });

  // BUDGET ITEMS ENDPOINTS
  
  // Create budget item
  app.post("/api/budget-items", requireAuth, async (req, res) => {
    try {
      const { budgetId, activityId, phaseId, quantity, unitPrice, manualUnitPrice } = req.body;
      const userId = (req as any).user.id;
      const aid = parseInt(activityId);
      const qtyParsed = parseBudgetQuantity(quantity);

      if (!budgetId || !aid) {
        return res.status(400).json({ message: "Datos incompletos para crear elemento de presupuesto" });
      }
      if (!qtyParsed.ok) {
        return res.status(400).json({ message: qtyParsed.message });
      }
      const qty = qtyParsed.value;

      const owned = await assertBudgetOwnedByUser(parseInt(budgetId), userId);
      if (!owned) {
        return res.status(404).json({ message: "Presupuesto no encontrado" });
      }
      const [budgetRow] = await db.select({ projectId: budgets.projectId }).from(budgets).where(eq(budgets.id, owned.id)).limit(1);

      // El precio lo calcula el servidor (APU en vivo con overrides del proyecto),
      // salvo que el usuario lo haya escrito a mano (manualUnitPrice: true) o que
      // la actividad no tenga composiciones (fallback al precio enviado).
      let finalUnitPrice = parseFloat(unitPrice);
      let apu: Awaited<ReturnType<typeof computeActivityApu>> | null = null;
      if (manualUnitPrice !== true) {
        try {
          apu = await computeActivityApu(aid, budgetRow.projectId, null, { includeOptions: false });
          if (apu.rows.length > 0 && apu.totalUnitPrice > 0) finalUnitPrice = apu.totalUnitPrice;
          else apu = null;
        } catch (e) {
          console.warn("APU en vivo no disponible para actividad", aid, e);
          apu = null;
        }
      }
      if (!Number.isFinite(finalUnitPrice) || finalUnitPrice < 0) {
        return res.status(400).json({ message: "Precio unitario inválido" });
      }

      const roundedPu = Math.round(finalUnitPrice * 100) / 100;
      const roundedSt = Math.round(qty * finalUnitPrice * 100) / 100;
      const budgetItem = await dbStorage.createBudgetItem({
        budgetId: owned.id,
        activityId: aid,
        phaseId: phaseId ? parseInt(phaseId) : null,
        quantity: String(qty),
        unitPrice: String(roundedPu),
        subtotal: String(roundedSt),
      } as any);

      if (apu) {
        const saved = await saveBudgetItemPrice(budgetItem.id, apu);
        return res.status(201).json({ ...budgetItem, unitPrice: String(saved.unitPrice), subtotal: String(saved.subtotal), pricedBy: "apu" });
      }
      await recomputeBudgetTotal(owned.id);
      res.status(201).json({ ...budgetItem, pricedBy: "manual" });
    } catch (error) {
      console.error("Error creating budget item:", error);
      res.status(500).json({ message: "Error al crear elemento de presupuesto" });
    }
  });

  // Get budget items by budget ID
  app.get("/api/budget-items", requireAuth, async (req, res) => {
    try {
      const { budgetId } = req.query;
      
      if (!budgetId) {
        return res.status(400).json({ message: "ID de presupuesto requerido" });
      }

      const owned = await assertBudgetOwnedByUser(parseInt(budgetId as string), (req as any).user.id);
      if (!owned) {
        return res.status(404).json({ message: "Presupuesto no encontrado" });
      }

      const items = await dbStorage.getBudgetItemsByBudgetId(parseInt(budgetId as string));
      res.json(items);
    } catch (error) {
      console.error("Error getting budget items:", error);
      res.status(500).json({ message: "Error al obtener elementos del presupuesto" });
    }
  });

  // Update budget item
  app.put("/api/budget-items/:id", requireAuth, async (req, res) => {
    try {
      const itemId = parseInt(req.params.id);
      const userId = (req as any).user.id;
      const body = req.body || {};

      const owned = await assertBudgetItemOwnedByUser(itemId, userId);
      if (!owned) {
        return res.status(404).json({ message: "Elemento no encontrado" });
      }
      const [current] = await db
        .select({ item: budgetItems, projectId: budgets.projectId })
        .from(budgetItems)
        .innerJoin(budgets, eq(budgetItems.budgetId, budgets.id))
        .where(eq(budgetItems.id, itemId))
        .limit(1);

      // Solo campos editables (nunca budgetId → no se puede mover a otro presupuesto)
      const nextActivityId = body.activityId != null ? parseInt(body.activityId) : current.item.activityId;
      const nextPhaseId = body.phaseId !== undefined ? (body.phaseId ? parseInt(body.phaseId) : null) : current.item.phaseId;
      let nextQty: number;
      if (body.quantity != null) {
        const qtyParsed = parseBudgetQuantity(body.quantity);
        if (!qtyParsed.ok) {
          return res.status(400).json({ message: qtyParsed.message });
        }
        nextQty = qtyParsed.value;
      } else {
        nextQty = parseFloat(String(current.item.quantity));
      }
      if (!nextActivityId || !(nextQty > 0)) {
        return res.status(400).json({ message: "Datos inválidos" });
      }
      const currentUnit = parseFloat(String(current.item.unitPrice));
      const sentUnit = body.unitPrice != null ? parseFloat(body.unitPrice) : null;
      const activityChanged = nextActivityId !== current.item.activityId;
      const manual = body.manualUnitPrice === true ||
        (body.reprice !== true && !activityChanged && sentUnit != null && Number.isFinite(sentUnit) && Math.abs(sentUnit - currentUnit) > 0.005);

      await db.update(budgetItems)
        .set({ activityId: nextActivityId, quantity: String(nextQty), phaseId: nextPhaseId })
        .where(eq(budgetItems.id, itemId));

      let pricedBy: "apu" | "manual" | "kept" = "kept";
      if (!manual && (body.reprice === true || activityChanged)) {
        try {
          const apu = await computeActivityApu(nextActivityId, current.projectId, itemId, { includeOptions: false });
          if (apu.rows.length > 0 && apu.totalUnitPrice > 0) {
            await saveBudgetItemPrice(itemId, apu);
            pricedBy = "apu";
          }
        } catch (e) {
          console.warn("APU en vivo no disponible para ítem", itemId, e);
        }
      }
      if (pricedBy !== "apu") {
        const unit = manual && sentUnit != null && Number.isFinite(sentUnit) && sentUnit >= 0
          ? sentUnit
          : (activityChanged && sentUnit != null && Number.isFinite(sentUnit) ? sentUnit : currentUnit);
        await db.update(budgetItems)
          .set({ unitPrice: String(Math.round(unit * 100) / 100), subtotal: String(Math.round(unit * nextQty * 100) / 100) })
          .where(eq(budgetItems.id, itemId));
        if (manual) {
          await clearBudgetItemSnapshot(itemId);
          pricedBy = "manual";
        }
        await recomputeBudgetTotal(current.item.budgetId);
      }

      const [updatedItem] = await db.select().from(budgetItems).where(eq(budgetItems.id, itemId)).limit(1);
      res.json({ ...updatedItem, pricedBy });
    } catch (error) {
      console.error("Error updating budget item:", error);
      res.status(500).json({ message: "Error al actualizar elemento del presupuesto" });
    }
  });

  // Delete budget item
  app.delete("/api/budget-items/:id", requireAuth, async (req, res) => {
    try {
      const itemId = parseInt(req.params.id);
      const userId = (req as any).user.id;

      const owned = await assertBudgetItemOwnedByUser(itemId, userId);
      if (!owned) {
        return res.status(404).json({ message: "Elemento no encontrado" });
      }

      await dbStorage.deleteBudgetItem(itemId);
      await recomputeBudgetTotal(owned.budgetId);
      res.json({ message: "Elemento eliminado exitosamente" });
    } catch (error) {
      console.error("Error deleting budget item:", error);
      res.status(500).json({ message: "Error al eliminar elemento del presupuesto" });
    }
  });

  // Delete all items from a budget (for editing)
  app.delete("/api/budgets/:id/items", requireAuth, async (req, res) => {
    try {
      const budgetId = parseInt(req.params.id);
      const userId = (req as any).user.id;

      const owned = await assertBudgetOwnedByUser(budgetId, userId);
      if (!owned) {
        return res.status(404).json({ message: "Presupuesto no encontrado" });
      }
      
      // Get all budget items first
      const items = await dbStorage.getBudgetItemsByBudgetId(budgetId);
      
      // Delete each item
      for (const item of items) {
        await dbStorage.deleteBudgetItem(item.id);
      }
      
      res.json({ 
        message: "Todos los elementos del presupuesto eliminados exitosamente",
        deletedCount: items.length 
      });
    } catch (error) {
      console.error("Error deleting budget items:", error);
      res.status(500).json({ message: "Error al eliminar elementos del presupuesto" });
    }
  });

  // Site statistics - Get visitor count and registered users
  router.get('/site-stats', async (req, res) => {
    try {
      // Get visit count
      let stats = await db.select().from(siteStats).limit(1);
      
      // If no stats exist, create initial record
      if (stats.length === 0) {
        const newStats = await db.insert(siteStats).values({
          visitCount: 30433
        }).returning();
        stats = newStats;
      }
      
      // Get registered users count (real users from database)
      const userCountResult = await db.select({ count: sql<number>`count(*)` }).from(users);
      const registeredUsers = Number(userCountResult[0]?.count || 0);
      
      // Increment visit count
      const newVisitCount = (stats[0]?.visitCount || 30433) + 1;
      await db.update(siteStats)
        .set({ visitCount: newVisitCount, lastUpdated: new Date() })
        .where(eq(siteStats.id, stats[0].id));
      
      res.json({
        visitCount: newVisitCount,
        registeredUsers: registeredUsers
      });
    } catch (error) {
      console.error("Error fetching site stats:", error);
      // Return default values on error
      res.json({
        visitCount: 30433,
        registeredUsers: 174
      });
    }
  });

  // Register all routes under /api
  app.use('/api', router);
  
  console.log('API routes registered successfully');
  return app;
}