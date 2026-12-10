/**
 * Rutas de login por WhatsApp + dispositivos recordados.
 *   GET  /api/auth/wa/config
 *   POST /api/auth/wa/request        {phone}            (registrado: MICAA envía el código; desconocido: USE_INBOUND)
 *   POST /api/auth/wa/verify         {phone, code, deviceName?}
 *   POST /api/auth/wa/link/request   {phone}            (auth; disabled: USE_INBOUND)
 *   POST /api/auth/wa/link/verify    {phone, code}      (auth)
 *   POST /api/webhooks/evolution?token=...              (Evolution messages.upsert)
 *   GET  /api/auth/devices                              (auth)
 *   POST /api/auth/devices/:id/revoke                   (auth)
 *   POST /api/auth/logout                               (este dispositivo)
 *   POST /api/auth/logout-all                           (auth; todos)
 *   PATCH /api/auth/profile          {firstName?, lastName?} (auth; nombre opcional)
 */
import type { Express, Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import type { OtpStore, SessionStore, UserStore, AuthUser } from "./types";
import { createEvolutionSender, evolutionConfig, type WaSender } from "./evolution";
import { createOtpService, OTP_COOLDOWN_MS, OTP_TTL_MS } from "./otp";
import { createSessionService, clearSessionCookies, clientIp, jwtSecret, parseCookies, sha256, SESSION_COOKIE, type SessionService } from "./sessions";
import { e164ToDigits, maskPhone, normalizePhoneE164 } from "./phone";
import { extractLoginRequests, LOGIN_REQUEST_TEXT, webhookTokenOk } from "./webhook";
import { handleClaimPhoneReplies } from "../company-claim-wa";
import { createMemoryRefStore, normalizeRef, type LoginRefStore } from "./login-refs";

export interface WaAuthDeps {
  otp: OtpStore;
  users: UserStore;
  sessions: SessionStore;
  sender?: WaSender;
  now?: () => Date;
  log?: (m: string) => void;
  refs?: LoginRefStore;
}

export function publicUser(u: AuthUser) {
  return {
    id: u.id, username: u.username, email: u.email, firstName: u.firstName ?? null, lastName: u.lastName ?? null,
    role: u.role, userType: u.userType ?? null, city: u.city ?? null, country: u.country ?? null,
    phone: u.phone ?? null, phoneVerified: !!u.phoneVerified, isActive: u.isActive,
  };
}

const INVALID_PHONE = { ok: false, code: "INVALID_PHONE", message: "Número no válido. Escribí tu número de WhatsApp (ej. 71234567 o +591 71234567)." };
const INVALID_CODE = { ok: false, code: "INVALID_CODE", message: "Código incorrecto. Revisá los 6 dígitos." };
const noActive = (phone: string) => ({
  ok: false, code: "NO_ACTIVE_CODE",
  message: `No hay un código vigente para ${maskPhone(phone)} (venció, ya se usó o se envió a otro número). Si escribiste a MICAA desde otro WhatsApp, usá ese número, o pedí el código otra vez escribiendo a MICAA.`,
});
const TOO_MANY = { ok: false, code: "TOO_MANY_ATTEMPTS", message: "Demasiados intentos. Pide un código nuevo." };

export function registerWaAuthRoutes(app: Express, deps: WaAuthDeps): { sessions: SessionService } {
  const sender = deps.sender || createEvolutionSender();
  const log = deps.log || ((m: string) => console.log(m));
  const otp = createOtpService({ store: deps.otp, sender, now: deps.now, log });
  const sessions = createSessionService({ sessions: deps.sessions, users: deps.users, now: deps.now });
  const refs = deps.refs || createMemoryRefStore();
  const nowFn = deps.now || (() => new Date());

  /**
   * Número contra el que se verifica. Con ref del flujo "Abrir WhatsApp", el webhook sabe desde qué número
   * escribió el usuario: si pide useSender, se usa ese número; si no, se usa el escrito y, si no tiene código
   * vigente pero el remitente es otro, se avisa (PHONE_MISMATCH) en vez de "incorrecto o vencido".
   */
  function verifyTarget(req: Request): { phone: string | null; sender: string | null } {
    const ref = normalizeRef(req.body?.ref);
    const sender = ref ? refs.senderOf(ref, nowFn()) : null;
    if (sender && req.body?.useSender === true) return { phone: sender, sender };
    return { phone: normalizePhoneE164(req.body?.phone), sender };
  }
  function verifyErrorResponse(res: Response, reason: string, phone: string, sender: string | null) {
    if (reason === "too_many_attempts") return res.status(429).json(TOO_MANY);
    if (reason === "no_active" && sender && sender !== phone) {
      return res.status(409).json({
        ok: false, code: "PHONE_MISMATCH", senderMasked: maskPhone(sender),
        message: `El código se envió al WhatsApp desde el que escribiste (${maskPhone(sender)}), que no es el número del formulario (${maskPhone(phone)}).`,
      });
    }
    if (reason === "no_active") return res.status(400).json(noActive(phone));
    return res.status(400).json(INVALID_CODE);
  }

  // Debe ir antes de cualquier ruta /api para que los handlers existentes vean el Bearer inyectado.
  app.use("/api", sessions.bridge);

  // Límite simple en memoria para /verify por IP (los intentos por código ya están en DB).
  const verifyHits = new Map<string, number[]>();
  function verifyRateOk(ip: string): boolean {
    const t = Date.now();
    const list = (verifyHits.get(ip) || []).filter((x) => t - x < 10 * 60_000);
    list.push(t);
    verifyHits.set(ip, list);
    if (verifyHits.size > 10000) verifyHits.delete(verifyHits.keys().next().value!);
    return list.length <= 30;
  }

  async function currentUser(req: Request): Promise<AuthUser | null> {
    const h = req.headers.authorization;
    if (!h || !h.startsWith("Bearer ")) return null;
    try {
      const d: any = jwt.verify(h.slice(7), jwtSecret());
      const u = await deps.users.getById(Number(d.userId));
      return u && u.isActive ? u : null;
    } catch {
      return null;
    }
  }
  const requireUser = async (req: Request, res: Response, next: NextFunction) => {
    const u = await currentUser(req);
    if (!u) return res.status(401).json({ message: "Iniciá sesión" });
    (req as any).waUser = u;
    next();
  };

  function issueErrorResponse(res: Response, r: any) {
    if (r.reason === "send_failed") {
      return res.status(502).json({
        ok: false, code: "WA_SEND_FAILED",
        message: "No pudimos enviar el código por WhatsApp ahora. Intentá en unos minutos o usá “Abrir WhatsApp”.",
      });
    }
    res.setHeader("Retry-After", String(r.retryAfterSeconds));
    const message = r.reason === "cooldown"
      ? `Espera ${r.retryAfterSeconds} s antes de pedir otro código.`
      : "Pediste demasiados códigos. Intentá más tarde escribiendo de nuevo a MICAA por WhatsApp.";
    return res.status(429).json({ ok: false, code: r.reason === "cooldown" ? "COOLDOWN" : "RATE_LIMITED", message, retryAfterSeconds: r.retryAfterSeconds });
  }

  app.get("/api/auth/wa/config", async (_req, res) => {
    const enabled = sender.isConfigured();
    const num = enabled ? await sender.getInstanceNumber() : null;
    const digits = num ? e164ToDigits(num) : null;
    res.json({
      enabled,
      waNumber: digits,
      requestText: LOGIN_REQUEST_TEXT,
      waLink: digits ? `https://wa.me/${digits}?text=${encodeURIComponent(LOGIN_REQUEST_TEXT)}` : null,
      codeTtlSeconds: OTP_TTL_MS / 1000,
      cooldownSeconds: OTP_COOLDOWN_MS / 1000,
    });
  });

  // Flujo "Abrir WhatsApp" con ref: el texto prellenado lleva la ref para saber desde qué número escribe.
  const startHits = new Map<string, number[]>();
  app.post("/api/auth/wa/start", async (req, res) => {
    const ip = clientIp(req) || "?";
    const t = Date.now();
    const list = (startHits.get(ip) || []).filter((x) => t - x < 10 * 60_000);
    list.push(t);
    startHits.set(ip, list);
    if (startHits.size > 10000) startHits.delete(startHits.keys().next().value!);
    if (list.length > 30) return res.status(429).json({ ok: false, code: "RATE_LIMITED", message: "Demasiadas solicitudes." });
    const enabled = sender.isConfigured();
    const num = enabled ? await sender.getInstanceNumber() : null;
    const digits = num ? e164ToDigits(num) : null;
    if (!digits) return res.json({ ok: false, enabled, waLink: null });
    const ref = refs.create(nowFn());
    const text = `${LOGIN_REQUEST_TEXT} (ref ${ref})`;
    res.json({ ok: true, enabled, ref, requestText: text, waLink: `https://wa.me/${digits}?text=${encodeURIComponent(text)}` });
  });

  // Límite por IP para pedidos outbound (además de los límites por número de otp.issue).
  const outboundHits = new Map<string, number[]>();
  function outboundRateOk(ip: string): boolean {
    const t = Date.now();
    const list = (outboundHits.get(ip) || []).filter((x) => t - x < 3600_000);
    list.push(t);
    outboundHits.set(ip, list);
    if (outboundHits.size > 10000) outboundHits.delete(outboundHits.keys().next().value!);
    return list.length <= 20;
  }

  /**
   * Login "outbound" solo para cuentas ya registradas con ese teléfono: MICAA les manda el código.
   * Números desconocidos (registro): no se envía nada; se devuelve el flujo inbound (USE_INBOUND + wa.me).
   * purpose "link" sigue siendo solo inbound.
   */
  async function handleRequest(req: Request, res: Response, purpose: "login" | "link", _userId: number | null) {
    const phone = normalizePhoneE164(req.body?.phone);
    if (!phone) return res.status(400).json(INVALID_PHONE);
    if (!sender.isConfigured()) {
      return res.status(503).json({ ok: false, code: "WA_NOT_CONFIGURED", message: "El envío por WhatsApp no está disponible en este momento." });
    }
    if (purpose === "login") {
      const existing = await deps.users.findByPhone(phone);
      if (existing && existing.isActive && outboundRateOk(clientIp(req) || "?")) {
        const out = await otp.issue({ phone, ip: clientIp(req) || null, purpose: "login", channel: "outbound", userId: existing.id });
        if (out.ok) {
          log(`[wa-auth] outbound login user=${existing.id} phone=${maskPhone(phone)}`);
          return res.json({
            ok: true, mode: "outbound",
            message: "Te enviamos el código por WhatsApp. Escribilo acá; vence en 5 minutos.",
            codeTtlSeconds: OTP_TTL_MS / 1000,
          });
        }
        if (out.reason !== "send_failed") return issueErrorResponse(res, out);
        log(`[wa-auth] outbound falló para ${maskPhone(phone)}; se ofrece flujo inbound`);
      }
    }
    const digits = e164ToDigits((await sender.getInstanceNumber()) || "") || e164ToDigits(process.env.MICAA_WA_LOGIN_NUMBER || "") || "59176105183";
    const waLink = `https://wa.me/${digits}?text=${encodeURIComponent(LOGIN_REQUEST_TEXT)}`;
    return res.status(403).json({
      ok: false,
      code: "USE_INBOUND",
      message: "MICAA no inicia el mensaje. Abrí WhatsApp, enviá «Quiero mi código MICAA» al número de MICAA y te respondemos con el código.",
      waLink,
      requestText: LOGIN_REQUEST_TEXT,
    });
  }

  app.post("/api/auth/wa/request", async (req, res) => {
    try { await handleRequest(req, res, "login", null); }
    catch (e) { console.error("[wa-auth] request error", e); res.status(500).json({ ok: false, message: "Error al pedir el código" }); }
  });

  app.post("/api/auth/wa/verify", async (req, res) => {
    try {
      if (!verifyRateOk(clientIp(req))) return res.status(429).json(TOO_MANY);
      const { phone, sender: refSender } = verifyTarget(req);
      const code = String(req.body?.code ?? "").replace(/\D/g, "");
      if (!phone) return res.status(400).json(INVALID_PHONE);
      const v = await otp.verify(phone, code);
      if (!v.ok) return verifyErrorResponse(res, v.reason, phone, refSender);

      let user = await deps.users.findByPhone(phone);
      let isNewUser = false;
      if (!user) {
        user = await deps.users.createForPhone(phone);
        isNewUser = true;
        log(`[wa-auth] cuenta creada user=${user.id} phone=${maskPhone(phone)}`);
      } else if (!user.phoneVerified) {
        // Cuenta existente con ese número (p. ej. registro antiguo): el código acaba de probar que el número es suyo.
        if ((await deps.users.setPhone(user.id, phone)) === "ok") user = { ...user, phoneVerified: true };
      }
      if (!user.isActive) return res.status(403).json({ ok: false, message: "Cuenta desactivada. Contactá al administrador." });
      await deps.users.touchLastLogin(user.id);
      const { token } = await sessions.start(req, res, user, "whatsapp", req.body?.deviceName);
      res.json({ success: true, ok: true, token, user: publicUser(user), isNewUser });
    } catch (e) {
      console.error("[wa-auth] verify error", e);
      res.status(500).json({ ok: false, message: "Error al verificar el código" });
    }
  });

  app.post("/api/auth/wa/link/request", requireUser, async (req, res) => {
    try { await handleRequest(req, res, "link", (req as any).waUser.id); }
    catch (e) { console.error("[wa-auth] link request error", e); res.status(500).json({ ok: false, message: "Error al pedir el código" }); }
  });

  app.post("/api/auth/wa/link/verify", requireUser, async (req, res) => {
    try {
      if (!verifyRateOk(clientIp(req))) return res.status(429).json(TOO_MANY);
      const me: AuthUser = (req as any).waUser;
      const { phone, sender: refSender } = verifyTarget(req);
      const code = String(req.body?.code ?? "").replace(/\D/g, "");
      if (!phone) return res.status(400).json(INVALID_PHONE);
      const v = await otp.verify(phone, code);
      if (!v.ok) return verifyErrorResponse(res, v.reason, phone, refSender);
      // Aquí el usuario ya demostró que controla el número, así que sí podemos decir que está en uso.
      const r = await deps.users.setPhone(me.id, phone);
      if (r === "taken") return res.status(409).json({ ok: false, code: "PHONE_TAKEN", message: "Ese número ya está vinculado a otra cuenta MICAA." });
      log(`[wa-auth] número vinculado user=${me.id} phone=${maskPhone(phone)}`);
      res.json({ ok: true, phone });
    } catch (e) {
      console.error("[wa-auth] link verify error", e);
      res.status(500).json({ ok: false, message: "Error al vincular WhatsApp" });
    }
  });

  // Webhook Evolution. Siempre 200 (evita reintentos en bucle); nunca devuelve ni loguea el código.
  app.post("/api/webhooks/evolution", async (req, res) => {
    const token = (req.query?.token as string) || (req.headers["x-micaa-webhook-token"] as string);
    if (!webhookTokenOk(token, process.env.MICAA_WA_WEBHOOK_TOKEN)) return res.status(401).json({ ok: false });
    try {
      const { requests, skipped } = extractLoginRequests(req.body, { instance: evolutionConfig().instance });
      const results: string[] = [];
      for (const r of requests.slice(0, 5)) {
        // Mismos límites por número que el fallback (protege el número de bloqueos); sin IP (viene de Evolution).
        if (r.ref) refs.bind(r.ref, r.phone, nowFn());
        const out = await otp.issue({ phone: r.phone, ip: null, purpose: "login", channel: "inbound" });
        results.push(out.ok ? "sent" : out.reason);
        if (!out.ok) {
          log(`[wa-auth] inbound ${maskPhone(r.phone)} no enviado: ${out.reason}`);
          // Antes el usuario escribía a MICAA y no recibía nada (parecía "el teléfono no responde").
          if (out.reason !== "send_failed") {
            const mins = Math.max(1, Math.ceil((out.retryAfterSeconds || 60) / 60));
            try {
              await sender.sendText(
                r.phone,
                out.reason === "cooldown"
                  ? `Esperá ${out.retryAfterSeconds} s y pedí el código de nuevo.`
                  : `Pediste demasiados códigos. Probá de nuevo en unos ${mins} min escribiendo otra vez a MICAA.`,
              );
            } catch (e: any) {
              log(`[wa-auth] no se pudo avisar límite a ${maskPhone(r.phone)}: ${e?.message || e}`);
            }
          }
        }
      }
      // Claim flow: salesperson replies with responsible person's WA → pending admin approval (no auto-send).
      let claimHits = 0;
      try {
        const claim = await handleClaimPhoneReplies(req.body, { instance: evolutionConfig().instance });
        claimHits = claim.hits.length;
        for (const h of claim.hits) {
          log(`[company-claim] pending owner ${h.proposedOwnerPhone} for #${h.companyId} ${h.companyName} (from ${h.fromPhone})`);
        }
      } catch (ce: any) {
        log(`[company-claim] handler error: ${ce?.message || ce}`);
      }
      res.json({ ok: true, processed: requests.length, results, skipped: skipped.length, claimHits });
    } catch (e) {
      console.error("[wa-auth] webhook error", e);
      res.json({ ok: false });
    }
  });

  // Nombre opcional (cuentas creadas por WhatsApp no lo tienen)
  app.patch("/api/auth/profile", requireUser, async (req, res) => {
    const me: AuthUser = (req as any).waUser;
    const clean = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim().slice(0, 80) : null);
    await deps.users.updateName(me.id, clean(req.body?.firstName), clean(req.body?.lastName));
    res.json({ ok: true });
  });

  app.get("/api/auth/devices", requireUser, async (req, res) => {
    const me: AuthUser = (req as any).waUser;
    const current = sessions.currentSessionId(req);
    const list = await sessions.list(me.id);
    res.json({
      devices: list.map((s) => ({
        id: s.id, deviceName: s.deviceName, authMethod: s.authMethod,
        createdAt: s.createdAt, lastSeenAt: s.lastSeenAt, expiresAt: s.expiresAt, current: s.id === current,
      })),
    });
  });

  app.post("/api/auth/devices/:id/revoke", requireUser, async (req, res) => {
    const me: AuthUser = (req as any).waUser;
    const ok = await sessions.revoke(me.id, String(req.params.id));
    if (sessions.currentSessionId(req) === req.params.id) clearSessionCookies(req, res);
    res.status(ok ? 200 : 404).json({ ok });
  });

  // Cerrar sesión en este dispositivo: funciona aunque el JWT ya no sea válido (usa la cookie).
  app.post("/api/auth/logout", async (req, res) => {
    try {
      let sid = sessions.currentSessionId(req);
      let uid: number | null = null;
      const u = await currentUser(req);
      if (u) uid = u.id;
      if (!sid) {
        const ck = parseCookies(req.headers.cookie)[SESSION_COOKIE];
        if (ck) {
          const s = await deps.sessions.findByTokenHash(sha256(ck));
          if (s) { sid = s.id; uid = s.userId; }
        }
      }
      if (sid && uid != null) await sessions.revoke(uid, sid);
    } catch (e) {
      console.error("[wa-auth] logout error", e);
    }
    clearSessionCookies(req, res);
    res.json({ ok: true });
  });

  app.post("/api/auth/logout-all", requireUser, async (req, res) => {
    const me: AuthUser = (req as any).waUser;
    const n = await sessions.revokeAll(me.id);
    clearSessionCookies(req, res);
    res.json({ ok: true, revoked: n });
  });

  return { sessions };
}
