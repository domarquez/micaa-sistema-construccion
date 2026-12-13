import { date, pgTable, text, serial, integer, boolean, decimal, timestamp, jsonb } from "drizzle-orm/pg-core";
import { relations } from "drizzle-orm";
import { createInsertSchema } from "drizzle-zod";
import { z } from "zod";

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  email: text("email").notNull().unique(),
  password: text("password").notNull(),
  firstName: text("first_name"),
  lastName: text("last_name"),
  phone: text("phone").unique(),
  phoneVerified: boolean("phone_verified").default(false),
  emailVerified: boolean("email_verified").default(false),
  role: text("role").notNull().default("user"), // 'admin', 'user'
  userType: text("user_type").notNull().default("architect"), // 'architect', 'constructor', 'supplier'
  isActive: boolean("is_active").notNull().default(true),
  city: text("city"),
  country: text("country").default("Bolivia"),
  createdAt: timestamp("created_at").defaultNow(),
  lastLogin: timestamp("last_login"),
  // Plan MICAA Pro (migrations/0014_user_plans.sql, solo aditiva). Ver shared/plan.ts.
  plan: text("plan"),
  planPeriod: text("plan_period"),
  planPaidUntil: timestamp("plan_paid_until", { withTimezone: true }),
  planActivatedAt: timestamp("plan_activated_at", { withTimezone: true }),
  planActivatedBy: integer("plan_activated_by"),
  planRequestedAt: timestamp("plan_requested_at", { withTimezone: true }),
  planRequestedPeriod: text("plan_requested_period"),
});

export const phoneVerificationCodes = pgTable("phone_verification_codes", {
  id: serial("id").primaryKey(),
  phone: text("phone").notNull(),
  code: text("code").notNull(),
  type: text("type").notNull().default("register"), // 'register', 'password_reset', 'login'
  expiresAt: timestamp("expires_at").notNull(),
  used: boolean("used").default(false),
  createdAt: timestamp("created_at").defaultNow(),
});

// Login por WhatsApp (OTP). Migración: migrations/0002_wa_otp_login.sql (solo aditiva, NO db:push)
export const authOtpCodes = pgTable("auth_otp_codes", {
  id: serial("id").primaryKey(),
  phone: text("phone").notNull(), // E.164
  codeHash: text("code_hash").notNull(), // HMAC-SHA256, nunca el código en claro
  purpose: text("purpose").notNull().default("login"), // 'login' | 'link'
  channel: text("channel").notNull().default("outbound"), // 'outbound' (Enviarme el código) | 'inbound' (Abrir WhatsApp)
  userId: integer("user_id"),
  requestIp: text("request_ip"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(5),
  sendStatus: text("send_status").notNull().default("pending"), // 'pending' | 'sent' | 'failed'
  providerMessageId: text("provider_message_id"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
export type AuthOtpCode = typeof authOtpCodes.$inferSelect;

// Dispositivos recordados (sesión de 1 año, deslizante, cookie httpOnly)
export const userSessions = pgTable("user_sessions", {
  id: text("id").primaryKey(), // uuid
  userId: integer("user_id").notNull(),
  tokenHash: text("token_hash").notNull().unique(), // sha256 del token de la cookie
  deviceName: text("device_name"),
  userAgent: text("user_agent"),
  ip: text("ip"),
  authMethod: text("auth_method").notNull().default("whatsapp"), // 'whatsapp' | 'password'
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }),
});
export type UserSession = typeof userSessions.$inferSelect;

export const insertPhoneVerificationCodeSchema = createInsertSchema(phoneVerificationCodes).omit({ id: true });
export type PhoneVerificationCode = typeof phoneVerificationCodes.$inferSelect;
export type InsertPhoneVerificationCode = z.infer<typeof insertPhoneVerificationCodeSchema>;

export const constructionPhases = pgTable("construction_phases", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  // migración 0004 (aditiva): orden constructivo y estado (las fases antiguas se desactivan, no se borran)
  slug: text("slug"),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
});

// Familias de actividades por fase (migración 0004). parent_id = subfamilia (variantes: «Ver variantes»).
export const activityFamilies = pgTable("activity_families", {
  id: serial("id").primaryKey(),
  phaseId: integer("phase_id").notNull().references(() => constructionPhases.id),
  parentId: integer("parent_id"),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  sortOrder: integer("sort_order").notNull().default(0),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const materialCategories = pgTable("material_categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
});

export const activities = pgTable("activities", {
  id: serial("id").primaryKey(),
  phaseId: integer("phase_id").notNull().references(() => constructionPhases.id),
  name: text("name").notNull(),
  unit: text("unit").notNull(),
  description: text("description"),
  unitPrice: decimal("unit_price", { precision: 10, scale: 2 }).default("0"),
  createdBy: integer("created_by"),
  originalActivityId: integer("original_activity_id"),
  isSystemDefault: boolean("is_system_default").default(true),
  isPublic: boolean("is_public").default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
  // migración 0004 (aditiva)
  familyId: integer("family_id"),
  sortOrder: integer("sort_order").notNull().default(0),
  synonyms: text("synonyms"),
  isActive: boolean("is_active").notNull().default(true),
  replacedById: integer("replaced_by_id"),
});

export const materials = pgTable("materials", {
  id: serial("id").primaryKey(),
  categoryId: integer("category_id").notNull().references(() => materialCategories.id),
  name: text("name").notNull(),
  unit: text("unit").notNull(),
  price: decimal("price", { precision: 10, scale: 2 }).notNull(),
  description: text("description"),
  lastUpdated: timestamp("last_updated").defaultNow(),
  // Fase 1: rebase estimado (no pisa `price`)
  rebasedPrice: decimal("rebased_price", { precision: 10, scale: 2 }),
  rebasedAt: timestamp("rebased_at"),
  priceOrigin: text("price_origin"), // importado | mixto | nacional
  /** Peso en kg por unidad de venta (nullable; fill-only desde ingest). */
  weightKg: decimal("weight_kg", { precision: 12, scale: 4 }),
});

// Precios personalizados de materiales por usuario
export const userMaterialPrices = pgTable("user_material_prices", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  materialId: integer("material_id").references(() => materials.id), // Referencia opcional al material original
  originalMaterialName: text("original_material_name").notNull(), // Nombre original del material
  customMaterialName: text("custom_material_name").notNull(), // Nombre personalizado por el usuario
  price: decimal("price", { precision: 10, scale: 2 }).notNull(),
  unit: text("unit").notNull(),
  reason: text("reason"), // Motivo del cambio de precio/nombre
  city: text("city"),
  /** Provenance from WA/market ingest — display name (nullable). */
  supplierName: text("supplier_name"),
  /** Provenance phone from WA/market ingest (nullable). */
  supplierPhone: text("supplier_phone"),
  /** Peso en kg por unidad de venta reportado en la cotización (nullable). */
  weightKg: decimal("weight_kg", { precision: 12, scale: 4 }),
  /** FK a la guía de empresas (supplier_companies). Nullable; supplierName se conserva. */
  supplierCompanyId: integer("supplier_company_id"),
  isPublic: boolean("is_public").notNull().default(false),
  /** Moneda del precio guardado (siempre BOB tras conversión). */
  currency: text("currency").notNull().default("BOB"),
  /** Moneda original del ingest (p.ej. USD) cuando se convirtió. */
  originalCurrency: text("original_currency"),
  /** Monto original en originalCurrency (antes de convertir a BOB). */
  originalAmount: decimal("original_amount", { precision: 14, scale: 4 }),
  /** Tipo de cambio BCB usado para convertir a BOB. */
  fxRate: decimal("fx_rate", { precision: 12, scale: 4 }),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

/** Idempotency keys for price ingest endpoints (WhatsApp / market). Additive — run SQL on Railway. */
export const priceIngestKeys = pgTable("price_ingest_keys", {
  idempotencyKey: text("idempotency_key").primaryKey(),
  quoteId: integer("quote_id"),
  payloadHash: text("payload_hash"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Actividades personalizadas por usuario
export const userActivities = pgTable("user_activities", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  originalActivityId: integer("original_activity_id").notNull().references(() => activities.id),
  originalActivityName: text("original_activity_name").notNull(),
  customActivityName: text("custom_activity_name").notNull(),
  phaseId: integer("phase_id").notNull().references(() => constructionPhases.id),
  unit: text("unit").notNull(),
  description: text("description"),
  reason: text("reason"), // Motivo de la personalización
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Composiciones personalizadas para actividades de usuario
export const userActivityCompositions = pgTable("user_activity_compositions", {
  id: serial("id").primaryKey(),
  userActivityId: integer("user_activity_id").notNull().references(() => userActivities.id),
  materialId: integer("material_id").references(() => materials.id),
  laborId: integer("labor_id").references(() => laborCategories.id),
  toolId: integer("tool_id").references(() => tools.id),
  description: text("description").notNull(),
  unit: text("unit").notNull(),
  quantity: decimal("quantity", { precision: 12, scale: 4 }).notNull(),
  unitCost: decimal("unit_cost", { precision: 12, scale: 4 }).notNull(),
  type: text("type").notNull(), // 'material', 'labor', 'equipment'
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Actividades completamente nuevas creadas por usuario (no duplicadas)
export const customActivities = pgTable("custom_activities", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  name: text("name").notNull(),
  unit: text("unit").notNull(),
  description: text("description"),
  phaseId: integer("phase_id").references(() => constructionPhases.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Composiciones para actividades completamente nuevas
export const customActivityCompositions = pgTable("custom_activity_compositions", {
  id: serial("id").primaryKey(),
  customActivityId: integer("custom_activity_id").notNull().references(() => customActivities.id),
  materialId: integer("material_id").references(() => materials.id),
  laborId: integer("labor_id").references(() => laborCategories.id),
  toolId: integer("tool_id").references(() => tools.id),
  description: text("description").notNull(),
  unit: text("unit").notNull(),
  quantity: decimal("quantity", { precision: 12, scale: 4 }).notNull(),
  unitCost: decimal("unit_cost", { precision: 12, scale: 4 }).notNull(),
  type: text("type").notNull(), // 'material', 'labor', 'equipment'
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Sistema de publicidad para empresas
export const companyAdvertisements = pgTable("company_advertisements", {
  id: serial("id").primaryKey(),
  supplierId: integer("supplier_id").notNull().references(() => supplierCompanies.id),
  title: text("title").notNull(),
  description: text("description"),
  imageUrl: text("image_url").notNull(),
  linkUrl: text("link_url"), // URL externa o página de la empresa
  adType: text("ad_type").notNull().default("banner"), // 'banner', 'featured', 'popup'
  isActive: boolean("is_active").notNull().default(true),
  startDate: timestamp("start_date").defaultNow(),
  endDate: timestamp("end_date"),
  viewCount: integer("view_count").notNull().default(0),
  clickCount: integer("click_count").notNull().default(0),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

// Configuración del sistema público/premium
export const systemSettings = pgTable("system_settings", {
  id: serial("id").primaryKey(),
  settingKey: text("setting_key").notNull().unique(),
  settingValue: text("setting_value").notNull(),
  description: text("description"),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const projects = pgTable("projects", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  client: text("client"),
  location: text("location"),
  city: text("city"),
  country: text("country").default("Bolivia"),
  startDate: timestamp("start_date"),
  userId: integer("user_id").references(() => users.id),
  status: text("status").notNull().default('planning'), // planning, active, completed, cancelled
  // Porcentajes configurables para cálculos de costos
  equipmentPercentage: decimal("equipment_percentage", { precision: 5, scale: 2 }).notNull().default("5.00"),
  administrativePercentage: decimal("administrative_percentage", { precision: 5, scale: 2 }).notNull().default("8.00"),
  utilityPercentage: decimal("utility_percentage", { precision: 5, scale: 2 }).notNull().default("15.00"),
  taxPercentage: decimal("tax_percentage", { precision: 5, scale: 2 }).notNull().default("3.09"),
  socialChargesPercentage: decimal("social_charges_percentage", { precision: 5, scale: 2 }).notNull().default("71.18"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
  // migración 0005 (aditiva): ubicación + distancia para "Transporte y movilización" (shared/transport.ts)
  latitude: decimal("latitude", { precision: 9, scale: 6 }),
  longitude: decimal("longitude", { precision: 9, scale: 6 }),
  distanceKm: decimal("distance_km", { precision: 7, scale: 2 }),
  extraKm: decimal("extra_km", { precision: 7, scale: 2 }),
  transportMethod: text("transport_method"), // osrm | straight_x1.3 | preset | manual | none
  transportZone: text("transport_zone"),
  geoSource: text("geo_source"), // nominatim | pin
  geocodedAddress: text("geocoded_address"),
  geocodedQuery: text("geocoded_query"),
  transportUpdatedAt: timestamp("transport_updated_at"),
});

export const budgets = pgTable("budgets", {
  id: serial("id").primaryKey(),
  projectId: integer("project_id").notNull().references(() => projects.id),
  phaseId: integer("phase_id"), // Opcional - para compatibilidad hacia atrás
  total: decimal("total", { precision: 12, scale: 2 }).notNull().default('0'),
  status: text("status").notNull().default('draft'), // draft, active, completed
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
  // migración 0005 (aditiva): línea "Transporte y movilización" (incluida en total)
  transportCost: decimal("transport_cost", { precision: 12, scale: 2 }),
  transportSnapshot: jsonb("transport_snapshot"),
});

export const budgetItems = pgTable("budget_items", {
  id: serial("id").primaryKey(),
  budgetId: integer("budget_id").notNull().references(() => budgets.id),
  activityId: integer("activity_id").notNull().references(() => activities.id),
  phaseId: integer("phase_id").references(() => constructionPhases.id), // Nueva columna para organizar por fases
  quantity: decimal("quantity", { precision: 10, scale: 3 }).notNull(),
  unitPrice: decimal("unit_price", { precision: 10, scale: 2 }).notNull(),
  subtotal: decimal("subtotal", { precision: 12, scale: 2 }).notNull(),
});

// Composiciones de actividades - materiales, mano de obra y herramientas que conforman cada actividad
export const activityCompositions = pgTable("activity_compositions", {
  id: serial("id").primaryKey(),
  activityId: integer("activity_id").notNull().references(() => activities.id),
  materialId: integer("material_id").references(() => materials.id), // null para mano de obra y herramientas
  laborId: integer("labor_id").references(() => laborCategories.id), // null para materiales y herramientas
  toolId: integer("tool_id").references(() => tools.id), // null para materiales y mano de obra
  description: text("description").notNull(), // ej: "Mano de obra especializada", "Cemento Portland", "Retroexcavadora"
  unit: text("unit").notNull(),
  quantity: decimal("quantity", { precision: 10, scale: 4 }).notNull(), // rendimiento por unidad de actividad
  unitCost: decimal("unit_cost", { precision: 10, scale: 2 }).notNull(),
  type: text("type").notNull(), // 'material', 'labor', 'tool'
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

/**
 * Overrides de precio por proyecto / ítem para el APU en vivo.
 * Tabla NUEVA (aditiva) — aplicar migrations/0001_apu_live_overrides.sql en Neon
 * (NO usar db:push). budget_item_id NULL = aplica a todo el proyecto.
 *
 * Columnas aditivas que NO se declaran en los pgTable existentes (para que las
 * consultas actuales no fallen antes de aplicar la migración; el código las lee
 * con SELECT * / las escribe solo si existen):
 *   activity_compositions.waste_pct numeric NULL, activity_compositions.source_ref text NULL,
 *   budget_items.apu_snapshot jsonb NULL, budget_items.apu_computed_at timestamp NULL.
 */
export const projectPriceOverrides = pgTable("project_price_overrides", {
  id: serial("id").primaryKey(),
  projectId: integer("project_id").notNull().references(() => projects.id, { onDelete: "cascade" }),
  budgetItemId: integer("budget_item_id").references(() => budgetItems.id, { onDelete: "cascade" }),
  inputType: text("input_type").notNull(), // 'material' | 'labor' | 'equipment'
  inputId: integer("input_id").notNull(), // materials.id | labor_categories.id | tools.id
  source: text("source").notNull(), // 'base' | 'quote' | 'market' | 'manual'
  quoteId: integer("quote_id").references(() => userMaterialPrices.id, { onDelete: "set null" }),
  supplierPriceId: integer("supplier_price_id").references(() => materialSupplierPrices.id, { onDelete: "set null" }),
  manualPrice: decimal("manual_price", { precision: 12, scale: 4 }),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export type ProjectPriceOverride = typeof projectPriceOverrides.$inferSelect;

/**
 * Plantillas de proyecto predeterminadas (tablas NUEVAS, aditivas): aplicar
 * migrations/0003_project_templates.sql en Neon (NO usar db:push).
 * Columnas aditivas NO declaradas en `projects` (para no romper los SELECT actuales
 * antes de la migración): projects.template_id integer NULL, projects.template_params jsonb NULL.
 * El código las escribe solo si existen (ver server/project-templates.ts).
 */
export const projectTemplates = pgTable("project_templates", {
  id: serial("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  category: text("category").notNull(),
  description: text("description"),
  coverImageUrl: text("cover_image_url"),
  unitRef: text("unit_ref").notNull().default("m2"),
  refQuantityFormula: text("ref_quantity_formula").notNull().default("1"),
  paramsSchema: jsonb("params_schema").notNull().default({}),
  derived: jsonb("derived").notNull().default([]),
  defaultCity: text("default_city").notNull().default("Santa Cruz"),
  isPremium: boolean("is_premium").notNull().default(false),
  priceBs: decimal("price_bs", { precision: 10, scale: 2 }),
  isActive: boolean("is_active").notNull().default(false),
  inactiveReason: text("inactive_reason"),
  version: integer("version").notNull().default(1),
  sortOrder: integer("sort_order").notNull().default(0),
  createdBy: integer("created_by").references(() => users.id),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const projectTemplateItems = pgTable("project_template_items", {
  id: serial("id").primaryKey(),
  templateId: integer("template_id").notNull().references(() => projectTemplates.id, { onDelete: "cascade" }),
  phaseId: integer("phase_id").notNull().references(() => constructionPhases.id),
  activityId: integer("activity_id").references(() => activities.id),
  missingKey: text("missing_key"),
  missingName: text("missing_name"),
  quantityFormula: text("quantity_formula").notNull(),
  defaultQuantity: decimal("default_quantity", { precision: 12, scale: 3 }).notNull().default("0"),
  breakdown: text("breakdown"),
  isOptional: boolean("is_optional").notNull().default(false),
  sortOrder: integer("sort_order").notNull().default(0),
});

export const userTemplateEntitlements = pgTable("user_template_entitlements", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  templateId: integer("template_id").references(() => projectTemplates.id, { onDelete: "cascade" }),
  source: text("source").notNull().default("purchase"), // purchase | plan | promo | admin
  expiresAt: timestamp("expires_at"),
  createdAt: timestamp("created_at").defaultNow(),
});

export type ProjectTemplate = typeof projectTemplates.$inferSelect;
export type ProjectTemplateItem = typeof projectTemplateItems.$inferSelect;
export type UserTemplateEntitlement = typeof userTemplateEntitlements.$inferSelect;

/** Historial diario del TCO oficial BCB (Bs/$us). */
export const exchangeRates = pgTable("exchange_rates", {
  id: serial("id").primaryKey(),
  rateDate: date("rate_date").notNull().unique(),
  rate: decimal("rate", { precision: 12, scale: 4 }).notNull(),
  source: text("source").notNull().default("bcb_tco"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).defaultNow().notNull(),
});

export const priceSettings = pgTable("price_settings", {
  id: serial("id").primaryKey(),
  usdExchangeRate: decimal("usd_exchange_rate", { precision: 10, scale: 4 }).notNull().default("6.96"),
  inflationFactor: decimal("inflation_factor", { precision: 10, scale: 4 }).notNull().default("1.0000"),
  globalAdjustmentFactor: decimal("global_adjustment_factor", { precision: 10, scale: 4 }).notNull().default("1.0000"),
  lastUpdated: timestamp("last_updated").defaultNow().notNull(),
  updatedBy: text("updated_by"),
});



export const cityPriceFactors = pgTable("city_price_factors", {
  id: serial("id").primaryKey(),
  city: text("city").notNull(),
  country: text("country").notNull().default("Bolivia"),
  materialsFactor: decimal("materials_factor", { precision: 10, scale: 4 }).notNull().default("1.0000"),
  laborFactor: decimal("labor_factor", { precision: 10, scale: 4 }).notNull().default("1.0000"),
  equipmentFactor: decimal("equipment_factor", { precision: 10, scale: 4 }).notNull().default("1.0000"),
  transportFactor: decimal("transport_factor", { precision: 10, scale: 4 }).notNull().default("1.0000"),
  description: text("description"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const supplierCompanies = pgTable("supplier_companies", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull().references(() => users.id),
  companyName: text("company_name").notNull(),
  businessType: text("business_type"), // 'wholesaler', 'retailer', 'manufacturer', 'distributor'
  speciality: text("speciality"), // 'acero', 'aluminio', 'cemento', 'agua', 'electricos', 'ceramicos', etc.
  description: text("description"),
  address: text("address"),
  city: text("city"),
  country: text("country").default("Bolivia"),
  phone: text("phone"),
  whatsapp: text("whatsapp"),
  website: text("website"),
  facebook: text("facebook"),
  instagram: text("instagram"),
  email: text("email"),
  logoUrl: text("logo_url"),
  logoThumbUrl: text("logo_thumb_url"),
  logoFormat: text("logo_format"), // square | wide
  logoQualityWarn: boolean("logo_quality_warn").default(false),
  imageUrls: text("image_urls").array(),
  openingHours: text("opening_hours"),
  deliveryInfo: text("delivery_info"),
  nit: text("nit"),
  productsServices: text("products_services"),
  waPriceReminders: boolean("wa_price_reminders").default(true),
  lastPriceReminderAt: timestamp("last_price_reminder_at"),
  profileCompletedAt: timestamp("profile_completed_at"),
  /** Plan/feature flags. Empty = beta defaults (all on when Destacada criteria met). Flip in Feb 2027. */
  features: jsonb("features").$type<Record<string, boolean>>().default({}),
  membershipType: text("membership_type").notNull().default("free"), // 'free', 'premium'
  membershipExpiresAt: timestamp("membership_expires_at"),
  /** Publicidad: destacado en guía (migración 0006, aditiva). */
  isFeatured: boolean("is_featured").notNull().default(false),
  featuredUntil: timestamp("featured_until"),
  adPlan: text("ad_plan"), // free | destacado | material | banner | beta
  isActive: boolean("is_active").notNull().default(true),
  isVerified: boolean("is_verified").notNull().default(false),
  rating: decimal("rating", { precision: 3, scale: 2 }).default("0.00"),
  reviewCount: integer("review_count").notNull().default(0),
  /** Guía unificada (SQL aditivo 2026-10-18). */
  normalizedName: text("normalized_name"),
  phoneNormalized: text("phone_normalized"),
  source: text("source").notNull().default("manual"), // manual | extractor | web
  categories: text("categories").array(),
  /** Free-text trades when "otro_servicio" is selected. */
  customTrades: text("custom_trades").array(),
  /** Gremio / asociación badges (e.g. Asociado CADECOCRUZ). */
  associations: text("associations").array(),
  branches: jsonb("branches"),
  contactStatus: text("contact_status"), // sin_contactar | contactado | respondio | no_responde | no_contactar | wa_inexistente
  priceListUrl: text("price_list_url"),
  /** Claim: pending_claim | claimed (MICAA-seeded profiles). */
  claimStatus: text("claim_status"),
  claimedAt: timestamp("claimed_at"),
  claimedByUserId: integer("claimed_by_user_id"),
  /** Contacts with roles: sales (cotizó), owner, marketing, other. */
  contacts: jsonb("contacts").$type<{phone:string;name?:string;role:string;isPrimary?:boolean}[]>().default([]),
  micaaCreated: boolean("micaa_created").default(false),
  /** Responsible WA proposed via reply/admin; admin must approve before it becomes an owner contact. */
  pendingOwnerPhone: text("pending_owner_phone"),
  pendingOwnerPhoneAt: timestamp("pending_owner_phone_at"),
  pendingOwnerPhoneFrom: text("pending_owner_phone_from"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const materialSupplierPrices = pgTable("material_supplier_prices", {
  id: serial("id").primaryKey(),
  materialId: integer("material_id").notNull().references(() => materials.id),
  supplierId: integer("supplier_id").notNull().references(() => supplierCompanies.id),
  price: decimal("price", { precision: 12, scale: 4 }).notNull(),
  currency: text("currency").notNull().default("BOB"),
  minimumQuantity: decimal("minimum_quantity", { precision: 10, scale: 2 }).default("1.00"),
  leadTimeDays: integer("lead_time_days").default(0),
  description: text("description"),
  isActive: boolean("is_active").notNull().default(true),
  lastUpdated: timestamp("last_updated").defaultNow(),
  validUntil: timestamp("valid_until"),
  createdAt: timestamp("created_at").defaultNow(),
});

// Listas de materiales (Capa 1 — snapshot; invitados usan localStorage)
export const companyServicePrices = pgTable("company_service_prices", {
  id: serial("id").primaryKey(),
  supplierId: integer("supplier_id").notNull().references(() => supplierCompanies.id),
  name: text("name").notNull(),
  unit: text("unit"),
  price: decimal("price", { precision: 12, scale: 4 }).notNull(),
  currency: text("currency").notNull().default("BOB"),
  description: text("description"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const materialLists = pgTable("material_lists", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  title: text("title").notNull().default("Mi lista"),
  city: text("city"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const materialListItems = pgTable("material_list_items", {
  id: serial("id").primaryKey(),
  listId: integer("list_id").notNull().references(() => materialLists.id),
  materialId: integer("material_id").notNull().references(() => materials.id),
  sourceKind: text("source_kind").notNull(), // base | person | supplier
  sourceId: integer("source_id"),
  qty: decimal("qty", { precision: 12, scale: 4 }).notNull().default("1"),
  unitPriceSnapshot: decimal("unit_price_snapshot", { precision: 12, scale: 4 }).notNull(),
  nameSnapshot: text("name_snapshot").notNull(),
  unitSnapshot: text("unit_snapshot").notNull(),
  sourceLabelSnapshot: text("source_label_snapshot"),
  createdAt: timestamp("created_at").defaultNow(),
});



export const tools = pgTable("tools", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  unit: text("unit").notNull(),
  unitPrice: decimal("unit_price", { precision: 10, scale: 2 }).notNull(),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const laborCategories = pgTable("labor_categories", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  unit: text("unit").notNull(),
  hourlyRate: decimal("hourly_rate", { precision: 10, scale: 2 }).notNull(),
  skillLevel: text("skill_level"), // 'basic', 'skilled', 'specialist'
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});

export const consultationMessages = pgTable("consultation_messages", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").references(() => users.id),
  name: text("name").notNull(),
  email: text("email").notNull(),
  messageType: text("message_type").notNull().default("consulta"), // 'consulta', 'sugerencia'
  subject: text("subject").notNull(),
  message: text("message").notNull(),
  status: text("status").notNull().default("pendiente"), // 'pendiente', 'leido', 'respondido'
  adminResponse: text("admin_response"),
  isPublic: boolean("is_public").notNull().default(false),
  createdAt: timestamp("created_at").defaultNow(),
  respondedAt: timestamp("responded_at"),
});

export const constructionNews = pgTable("construction_news", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  summary: text("summary").notNull(),
  content: text("content"),
  sourceUrl: text("source_url"),
  sourceName: text("source_name").notNull(),
  category: text("category").notNull().default("general"), // 'economia', 'gobierno', 'obras', 'tecnologia', 'normativa', 'general'
  isActive: boolean("is_active").notNull().default(true),
  publishedAt: timestamp("published_at"),
  createdAt: timestamp("created_at").defaultNow(),
  updatedAt: timestamp("updated_at").defaultNow(),
});



// Relations
export const constructionPhasesRelations = relations(constructionPhases, ({ many }) => ({
  activities: many(activities),
  budgets: many(budgets),
}));

export const materialCategoriesRelations = relations(materialCategories, ({ many }) => ({
  materials: many(materials),
}));

export const activitiesRelations = relations(activities, ({ one, many }) => ({
  phase: one(constructionPhases, {
    fields: [activities.phaseId],
    references: [constructionPhases.id],
  }),
  budgetItems: many(budgetItems),
  compositions: many(activityCompositions),
}));

export const activityCompositionsRelations = relations(activityCompositions, ({ one }) => ({
  activity: one(activities, {
    fields: [activityCompositions.activityId],
    references: [activities.id],
  }),
  material: one(materials, {
    fields: [activityCompositions.materialId],
    references: [materials.id],
  }),
  labor: one(laborCategories, {
    fields: [activityCompositions.laborId],
    references: [laborCategories.id],
  }),
  tool: one(tools, {
    fields: [activityCompositions.toolId],
    references: [tools.id],
  }),
}));

export const toolsRelations = relations(tools, ({ many }) => ({
  compositions: many(activityCompositions),
}));

export const laborCategoriesRelations = relations(laborCategories, ({ many }) => ({
  compositions: many(activityCompositions),
}));

export const materialsRelations = relations(materials, ({ one }) => ({
  category: one(materialCategories, {
    fields: [materials.categoryId],
    references: [materialCategories.id],
  }),
}));

export const projectsRelations = relations(projects, ({ many }) => ({
  budgets: many(budgets),
}));

export const budgetsRelations = relations(budgets, ({ one, many }) => ({
  project: one(projects, {
    fields: [budgets.projectId],
    references: [projects.id],
  }),
  phase: one(constructionPhases, {
    fields: [budgets.phaseId],
    references: [constructionPhases.id],
  }),
  items: many(budgetItems),
}));

export const budgetItemsRelations = relations(budgetItems, ({ one }) => ({
  budget: one(budgets, {
    fields: [budgetItems.budgetId],
    references: [budgets.id],
  }),
  activity: one(activities, {
    fields: [budgetItems.activityId],
    references: [activities.id],
  }),
}));

export const usersRelations = relations(users, ({ one }) => ({
  supplierCompany: one(supplierCompanies, {
    fields: [users.id],
    references: [supplierCompanies.userId],
  }),
}));

export const supplierCompaniesRelations = relations(supplierCompanies, ({ one, many }) => ({
  user: one(users, {
    fields: [supplierCompanies.userId],
    references: [users.id],
  }),
  materialPrices: many(materialSupplierPrices),
  advertisements: many(companyAdvertisements),
}));

export const companyAdvertisementsRelations = relations(companyAdvertisements, ({ one }) => ({
  supplier: one(supplierCompanies, {
    fields: [companyAdvertisements.supplierId],
    references: [supplierCompanies.id],
  }),
}));

export const materialSupplierPricesRelations = relations(materialSupplierPrices, ({ one }) => ({
  material: one(materials, {
    fields: [materialSupplierPrices.materialId],
    references: [materials.id],
  }),
  supplier: one(supplierCompanies, {
    fields: [materialSupplierPrices.supplierId],
    references: [supplierCompanies.id],
  }),
}));

export const consultationMessagesRelations = relations(consultationMessages, ({ one }) => ({
  user: one(users, {
    fields: [consultationMessages.userId],
    references: [users.id],
  }),
}));

// Schemas
export const insertUserSchema = createInsertSchema(users).omit({
  id: true,
  createdAt: true,
  lastLogin: true,
  // El plan solo lo cambia un admin (server/plans.ts), nunca el registro ni el perfil.
  plan: true,
  planPeriod: true,
  planPaidUntil: true,
  planActivatedAt: true,
  planActivatedBy: true,
  planRequestedAt: true,
  planRequestedPeriod: true,
});

export const insertMaterialCategorySchema = createInsertSchema(materialCategories).omit({
  id: true,
});

export const insertConstructionPhaseSchema = createInsertSchema(constructionPhases).omit({
  id: true,
});

export const insertActivitySchema = createInsertSchema(activities).omit({
  id: true,
});

export const insertMaterialSchema = createInsertSchema(materials).omit({
  id: true,
  lastUpdated: true,
});

export const insertProjectSchema = createInsertSchema(projects).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  name: z.string().min(1, "El nombre del proyecto es requerido"),
  client: z.string().optional(),
  location: z.string().optional(),
  startDate: z.union([z.string(), z.date()]).optional().nullable(),
  userId: z.number().optional(),
  status: z.string().optional(),
});

export const insertBudgetSchema = createInsertSchema(budgets).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  total: z.union([z.string(), z.number()]).transform(val => String(val)),
});

export const insertBudgetItemSchema = createInsertSchema(budgetItems).omit({
  id: true,
}).extend({
  quantity: z.union([z.string(), z.number()]).transform(val => String(val)),
  unitPrice: z.union([z.string(), z.number()]).transform(val => String(val)),
  subtotal: z.union([z.string(), z.number()]).transform(val => String(val)),
  phaseId: z.number().optional(),
});

export const insertPriceSettingsSchema = createInsertSchema(priceSettings).omit({
  id: true,
  lastUpdated: true,
});

export const insertActivityCompositionSchema = createInsertSchema(activityCompositions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertCityPriceFactorSchema = createInsertSchema(cityPriceFactors).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertSupplierCompanySchema = createInsertSchema(supplierCompanies).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertMaterialSupplierPriceSchema = createInsertSchema(materialSupplierPrices).omit({
  id: true,
  createdAt: true,
  lastUpdated: true,
}).extend({
  price: z.union([z.string(), z.number()]).transform(val => String(val)),
  minimumQuantity: z.union([z.string(), z.number()]).transform(val => String(val)).optional(),
  currency: z.string().optional(),
  leadTimeDays: z.number().optional(),
  description: z.string().optional(),
  isActive: z.boolean().optional(),
  validUntil: z.union([z.string(), z.date()]).transform(val => 
    typeof val === 'string' ? new Date(val) : val
  ).optional(),
}).partial({
  minimumQuantity: true,
  currency: true,
  leadTimeDays: true,
  description: true,
  isActive: true,
  validUntil: true,
});

export const insertToolSchema = createInsertSchema(tools).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertLaborCategorySchema = createInsertSchema(laborCategories).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertUserMaterialPriceSchema = createInsertSchema(userMaterialPrices).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  price: z.union([z.string(), z.number()]).transform(val => String(val)),
  weightKg: z
    .union([z.string(), z.number(), z.null(), z.undefined()])
    .optional()
    .transform((val) => (val == null || val === "" ? undefined : String(val))),
});

export const insertUserActivitySchema = createInsertSchema(userActivities).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
});

export const insertUserActivityCompositionSchema = createInsertSchema(userActivityCompositions).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  quantity: z.union([z.string(), z.number()]).transform(val => String(val)),
  unitCost: z.union([z.string(), z.number()]).transform(val => String(val)),
});

export const insertCompanyAdvertisementSchema = createInsertSchema(companyAdvertisements).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
  viewCount: true,
  clickCount: true,
}).extend({
  title: z.string().min(1, "El título es requerido"),
  imageUrl: z.string().min(1, "La imagen es requerida"),
  description: z.string().optional(),
  linkUrl: z.string().url().optional().or(z.literal("")),
  adType: z.string().optional(),
  startDate: z.union([z.string(), z.date()]).optional(),
  endDate: z.union([z.string(), z.date()]).optional(),
});

export const insertSystemSettingSchema = createInsertSchema(systemSettings).omit({
  id: true,
  updatedAt: true,
});

export const insertConsultationMessageSchema = createInsertSchema(consultationMessages).omit({
  id: true,
  status: true,
  adminResponse: true,
  isPublic: true,
  createdAt: true,
  respondedAt: true,
}).extend({
  name: z.string().min(1, "El nombre es requerido"),
  email: z.string().email("Email inválido"),
  subject: z.string().min(1, "El asunto es requerido"),
  message: z.string().min(10, "El mensaje debe tener al menos 10 caracteres"),
  messageType: z.enum(["consulta", "sugerencia"]).default("consulta"),
});

export const insertConstructionNewsSchema = createInsertSchema(constructionNews).omit({
  id: true,
  createdAt: true,
  updatedAt: true,
}).extend({
  title: z.string().min(1, "El título es requerido"),
  summary: z.string().min(1, "El resumen es requerido"),
  sourceName: z.string().min(1, "El nombre de la fuente es requerido"),
  category: z.enum(["economia", "gobierno", "obras", "tecnologia", "normativa", "general"]).default("general"),
  publishedAt: z.union([z.string(), z.date()]).optional(),
});

// Types
export type User = typeof users.$inferSelect;
export type InsertUser = z.infer<typeof insertUserSchema>;
export type MaterialCategory = typeof materialCategories.$inferSelect;
export type InsertMaterialCategory = z.infer<typeof insertMaterialCategorySchema>;
export type ConstructionPhase = typeof constructionPhases.$inferSelect;
export type InsertConstructionPhase = z.infer<typeof insertConstructionPhaseSchema>;
export type Activity = typeof activities.$inferSelect;
export type InsertActivity = z.infer<typeof insertActivitySchema>;
export type Material = typeof materials.$inferSelect;
export type CompanyServicePrice = typeof companyServicePrices.$inferSelect;
export type InsertMaterial = z.infer<typeof insertMaterialSchema>;
export type Project = typeof projects.$inferSelect;
export type InsertProject = z.infer<typeof insertProjectSchema>;
export type Budget = typeof budgets.$inferSelect;
export type InsertBudget = z.infer<typeof insertBudgetSchema>;
export type BudgetItem = typeof budgetItems.$inferSelect;
export type InsertBudgetItem = z.infer<typeof insertBudgetItemSchema>;
export type PriceSettings = typeof priceSettings.$inferSelect;
export type InsertPriceSettings = z.infer<typeof insertPriceSettingsSchema>;

// Extended types for queries with relations
export type MaterialWithCategory = Material & {
  category: MaterialCategory;
};

export type ActivityFamily = typeof activityFamilies.$inferSelect;

export type ActivityWithPhase = Activity & {
  phase: ConstructionPhase;
  family?: { id: number; name: string; parentId: number | null; parentName: string | null } | null;
};

export type BudgetWithProject = Budget & {
  project: Project;
  phase: ConstructionPhase;
};

export type ActivityComposition = typeof activityCompositions.$inferSelect;
export type InsertActivityComposition = z.infer<typeof insertActivityCompositionSchema>;

export type CityPriceFactor = typeof cityPriceFactors.$inferSelect;
export type InsertCityPriceFactor = z.infer<typeof insertCityPriceFactorSchema>;

export type BudgetItemWithActivity = BudgetItem & {
  activity: ActivityWithPhase;
};

export type ActivityWithCompositions = Activity & {
  phase: ConstructionPhase;
  compositions: (ActivityComposition & {
    material?: Material;
  })[];
};

export type SupplierCompany = typeof supplierCompanies.$inferSelect;
export type InsertSupplierCompany = z.infer<typeof insertSupplierCompanySchema>;

export type MaterialSupplierPrice = typeof materialSupplierPrices.$inferSelect;
export type InsertMaterialSupplierPrice = z.infer<typeof insertMaterialSupplierPriceSchema>;

export type SupplierCompanyWithUser = SupplierCompany & {
  user: User;
};

export type MaterialWithSupplierPrices = Material & {
  category: MaterialCategory;
  supplierPrices: (MaterialSupplierPrice & {
    supplier: SupplierCompany;
  })[];
};

export type Tool = typeof tools.$inferSelect;
export type InsertTool = z.infer<typeof insertToolSchema>;
export type LaborCategory = typeof laborCategories.$inferSelect;
export type InsertLaborCategory = z.infer<typeof insertLaborCategorySchema>;

export type UserMaterialPrice = typeof userMaterialPrices.$inferSelect;
export type PriceIngestKey = typeof priceIngestKeys.$inferSelect;
export type InsertUserMaterialPrice = z.infer<typeof insertUserMaterialPriceSchema>;

export type MaterialWithCustomPrice = Material & {
  category: MaterialCategory;
  customPrice?: UserMaterialPrice;
  hasCustomPrice: boolean;
};

export type CompanyAdvertisement = typeof companyAdvertisements.$inferSelect;
export type InsertCompanyAdvertisement = z.infer<typeof insertCompanyAdvertisementSchema>;

export type SystemSetting = typeof systemSettings.$inferSelect;
export type InsertSystemSetting = z.infer<typeof insertSystemSettingSchema>;

export type AdvertisementWithSupplier = CompanyAdvertisement & {
  supplier: SupplierCompany;
};

export type ActivityCompositionWithDetails = ActivityComposition & {
  material?: Material;
  labor?: LaborCategory;
  tool?: Tool;
};

export type ConsultationMessage = typeof consultationMessages.$inferSelect;
export type InsertConsultationMessage = z.infer<typeof insertConsultationMessageSchema>;

export type ConstructionNews = typeof constructionNews.$inferSelect;
export type InsertConstructionNews = z.infer<typeof insertConstructionNewsSchema>;

export type UserActivity = typeof userActivities.$inferSelect;
export type InsertUserActivity = z.infer<typeof insertUserActivitySchema>;
export type UserActivityComposition = typeof userActivityCompositions.$inferSelect;
export type InsertUserActivityComposition = z.infer<typeof insertUserActivityCompositionSchema>;

// Tipos extendidos para actividades
export interface ActivityWithCustomData extends ActivityWithPhase {
  isOriginal?: boolean;
  hasCustomActivity?: boolean;
  customActivity?: UserActivity;
}

export type ConsultationMessageWithUser = ConsultationMessage & {
  user?: User;
};

export const siteStats = pgTable("site_stats", {
  id: serial("id").primaryKey(),
  visitCount: integer("visit_count").notNull().default(30433),
  lastUpdated: timestamp("last_updated").defaultNow(),
});

export const insertSiteStatsSchema = createInsertSchema(siteStats).omit({ id: true });
export type SiteStats = typeof siteStats.$inferSelect;

export type InsertSiteStats = z.infer<typeof insertSiteStatsSchema>;

/** Analytics propio (migración 0007, idempotente al boot). Sin IPs. */
export const analyticsEvents = pgTable("analytics_events", {
  id: serial("id").primaryKey(), // bigserial en SQL; serial alcanza para tipado drizzle
  ts: timestamp("ts", { withTimezone: true }).notNull().defaultNow(),
  visitorId: text("visitor_id").notNull(),
  sessionId: text("session_id").notNull(),
  userId: integer("user_id"),
  path: text("path").notNull().default("/"),
  eventType: text("event_type").notNull(),
  eventData: jsonb("event_data").notNull().default({}),
  referrer: text("referrer"),
  device: text("device"),
  city: text("city"),
  durationMs: integer("duration_ms"),
});
export type AnalyticsEvent = typeof analyticsEvents.$inferSelect;

