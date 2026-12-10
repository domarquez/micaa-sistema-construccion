/**
 * Tests básicos del login por WhatsApp (Evolution MOCKEADO, stores en memoria, sin DB ni envíos reales).
 *   npm run test:wa-auth
 */
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-solo-para-tests";
process.env.MICAA_WA_WEBHOOK_TOKEN = "hook-test-token";
process.env.EVOLUTION_INSTANCE = "precios-ferreterias";

import assert from "node:assert/strict";
import express from "express";
import type { AddressInfo } from "node:net";
import { registerWaAuthRoutes } from "../server/wa-auth/routes";
import { createMemoryOtpStore, createMemorySessionStore, createMemoryUserStore } from "../server/wa-auth/memory-stores";
import { normalizePhoneE164 } from "../server/wa-auth/phone";
import { isLoginRequestText } from "../server/wa-auth/webhook";
import { EvolutionError, type WaSender } from "../server/wa-auth/evolution";

let clock = new Date("2026-10-04T12:00:00Z").getTime();
const now = () => new Date(clock);
const advance = (ms: number) => { clock += ms; };

const sent: { to: string; text: string }[] = [];
let failNext = false;
const sender: WaSender = {
  isConfigured: () => true,
  getInstanceNumber: async () => "+59178732644",
  async sendText(to, text) {
    if (failNext) { failNext = false; throw new EvolutionError("Evolution respondió 500", 500); }
    sent.push({ to, text });
    return { messageId: "MOCK" + sent.length };
  },
};
const logs: string[] = [];

const otp = createMemoryOtpStore();
const users = createMemoryUserStore([
  { id: 1, username: "diego", email: "diego@example.com", role: "user", isActive: true, phone: null },
  { id: 50, username: "legacy", email: "legacy@example.com", role: "user", isActive: true, phone: "+59176666666", phoneVerified: false },
]);
const sessions = createMemorySessionStore();

const app = express();
app.set("trust proxy", 1);
app.use(express.json());
registerWaAuthRoutes(app, { otp, users, sessions, sender, now, log: (m) => logs.push(m) });
// Ruta "existente" que usa el Bearer como los handlers actuales de routes.ts
import jwt from "jsonwebtoken";
app.get("/api/legacy-protected", (req, res) => {
  const h = req.headers.authorization;
  if (!h?.startsWith("Bearer ")) return res.status(401).json({ message: "Token requerido" });
  try { const d: any = jwt.verify(h.slice(7), process.env.JWT_SECRET!); res.json({ userId: d.userId }); }
  catch { res.status(401).json({ message: "Token inválido" }); }
});

const server = app.listen(0);
const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

async function call(method: string, path: string, body?: any, headers: Record<string, string> = {}) {
  const r = await fetch(base + path, {
    method,
    headers: { "Content-Type": "application/json", ...headers },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let json: any = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, json, setCookie: r.headers.getSetCookie?.() || [] };
}
const codeFromLastMessage = () => /(\d{6})/.exec(sent[sent.length - 1].text)![1];
const ip = (n: number) => ({ "X-Forwarded-For": `10.0.0.${n}` });
const inbound = (from: string, text: string) => ({
  event: "messages.upsert", instance: "precios-ferreterias",
  data: { key: { remoteJid: `${from}@s.whatsapp.net`, fromMe: false, id: "M" + from + String(clock) }, message: { conversation: text }, messageTimestamp: Math.floor(Date.now() / 1000) },
});
async function issueViaInbound(fromDigits: string) {
  const r = await call("POST", "/api/webhooks/evolution?token=hook-test-token", inbound(fromDigits, "Quiero mi código MICAA"));
  assert.equal(r.status, 200);
  return r;
}

let passed = 0;
async function test(name: string, fn: () => Promise<void>) {
  try { await fn(); passed++; console.log("  ✓", name); }
  catch (e) { console.error("  ✗", name); throw e; }
}

(async () => {
  console.log("wa-auth tests");

  await test("normaliza teléfonos a E.164 (+591 por defecto)", async () => {
    assert.equal(normalizePhoneE164("7123 4567"), "+59171234567");
    assert.equal(normalizePhoneE164("071234567"), "+59171234567");
    assert.equal(normalizePhoneE164("591-71234567"), "+59171234567");
    assert.equal(normalizePhoneE164("+591 (712) 34567"), "+59171234567");
    assert.equal(normalizePhoneE164("0059171234567"), "+59171234567");
    assert.equal(normalizePhoneE164("59171234567@s.whatsapp.net"), "+59171234567");
    assert.equal(normalizePhoneE164("+54 9 11 2345 6789"), "+5491123456789");
    assert.equal(normalizePhoneE164("1234"), null);
    assert.equal(normalizePhoneE164("+591 5123456"), null);
    assert.equal(normalizePhoneE164("abc"), null);
  });

  await test("texto de pedido por WhatsApp", async () => {
    assert.ok(isLoginRequestText("Quiero mi código MICAA"));
    assert.ok(isLoginRequestText("quiero mi codigo micaa!"));
    assert.ok(!isLoginRequestText("precio del cemento"));
  });

  await test("GET config devuelve link wa.me con el texto", async () => {
    const r = await call("GET", "/api/auth/wa/config");
    assert.equal(r.status, 200);
    assert.equal(r.json.waLink, "https://wa.me/59178732644?text=Quiero%20mi%20c%C3%B3digo%20MICAA");
  });

  let token = "";
  let cookie = "";
  await test("request de número NO registrado no envía (USE_INBOUND)", async () => {
    const n = sent.length;
    const r = await call("POST", "/api/auth/wa/request", { phone: "7123 4567" }, ip(1));
    assert.equal(r.status, 403);
    assert.equal(r.json.code, "USE_INBOUND");
    assert.match(r.json.waLink, /^https:\/\/wa\.me\/59178732644\?text=/);
    assert.equal(sent.length, n);
  });

  await test("inbound envía código (mensaje exacto, sin links) y no lo expone", async () => {
    const n = sent.length;
    await issueViaInbound("59171234567");
    assert.equal(sent.length, n + 1);
    assert.equal(sent[sent.length - 1].to, "+59171234567");
    assert.match(sent[sent.length - 1].text, /^Tu código MICAA es \d{6}\. Vence en 5 minutos\. Si no lo pediste, ignóralo\.$/);
    assert.ok(!/http/i.test(sent[sent.length - 1].text));
    const stored = otp.rows[otp.rows.length - 1];
    assert.notEqual(stored.codeHash, codeFromLastMessage(), "el código se guarda hasheado");
    assert.ok(!stored.codeHash.includes(codeFromLastMessage()));
    assert.ok(logs.every((l) => !l.includes(codeFromLastMessage())), "logs sin el código");
  });

  await test("cooldown de 120 s por número (inbound)", async () => {
    const n = sent.length;
    await issueViaInbound("59171234567");
    assert.equal(sent.length, n + 1, "aviso de cooldown (texto, no OTP nuevo) o nada");
    const otpSends = sent.filter((s) => /^Tu código MICAA es \d{6}/.test(s.text));
    assert.equal(otpSends.filter((s) => s.to === "+59171234567").length, 1);
  });

  let loginCode = "";
  await test("nuevo código tras cooldown para verify", async () => {
    advance(121_000);
    await issueViaInbound("59171234567");
    loginCode = codeFromLastMessage();
    assert.match(loginCode, /^\d{6}$/);
  });

  await test("verify: código incorrecto -> 400 genérico", async () => {
    const wrong = loginCode === "000000" ? "111111" : "000000";
    const r = await call("POST", "/api/auth/wa/verify", { phone: "71234567", code: wrong }, ip(1));
    assert.equal(r.status, 400);
    assert.equal(r.json.code, "INVALID_CODE");
  });

  await test("verify correcto: crea cuenta, emite JWT + cookie httpOnly 1 año", async () => {
    const r = await call("POST", "/api/auth/wa/verify", { phone: "+591 71234567", code: loginCode }, { ...ip(1), "User-Agent": "Mozilla/5.0 (Linux; Android 14) Chrome/120.0" });
    assert.equal(r.status, 200);
    assert.equal(r.json.isNewUser, true);
    assert.equal(r.json.user.phoneVerified, true, "cuenta creada por WhatsApp = teléfono verificado");
    assert.ok(r.json.token);
    const sc = r.setCookie.find((c: string) => c.startsWith("micaa_session="))!;
    assert.ok(sc, "cookie de sesión");
    assert.match(sc, /HttpOnly/i);
    assert.match(sc, /Max-Age=31536000/);
    assert.match(sc, /SameSite=Lax/i);
    cookie = sc.split(";")[0];
    token = r.json.token;
    const decoded: any = jwt.decode(token);
    assert.ok(decoded.sid);
    assert.equal(users.users.find((u) => u.phone === "+59171234567")?.id, r.json.user.id);
    assert.equal(sessions.rows[0].deviceName, "Chrome en Android");
  });

  await test("el código no se puede reutilizar", async () => {
    const r = await call("POST", "/api/auth/wa/verify", { phone: "71234567", code: loginCode }, ip(1));
    assert.equal(r.status, 400);
  });

  await test("dispositivo recordado: solo cookie (sin Bearer) autentica rutas existentes", async () => {
    const r = await call("GET", "/api/legacy-protected", undefined, { Cookie: cookie });
    assert.equal(r.status, 200);
    assert.equal(r.json.userId, users.users.find((u) => u.phone === "+59171234567")!.id);
  });

  await test("renovación deslizante: tras 2 h de uso se extiende expires_at", async () => {
    const before = sessions.rows[0].expiresAt.getTime();
    advance(2 * 3600_000);
    const r = await call("GET", "/api/legacy-protected", undefined, { Cookie: cookie });
    assert.equal(r.status, 200);
    assert.ok(sessions.rows[0].expiresAt.getTime() > before);
    assert.ok(r.setCookie.some((c: string) => c.startsWith("micaa_session=")), "cookie re-emitida");
  });

  await test("mis dispositivos + cerrar sesión en todos revoca JWT y cookie", async () => {
    const list = await call("GET", "/api/auth/devices", undefined, { Authorization: `Bearer ${token}` });
    assert.equal(list.status, 200);
    assert.equal(list.json.devices.length, 1);
    assert.equal(list.json.devices[0].current, true);
    const out = await call("POST", "/api/auth/logout-all", {}, { Authorization: `Bearer ${token}` });
    assert.equal(out.status, 200);
    assert.equal((await call("GET", "/api/legacy-protected", undefined, { Authorization: `Bearer ${token}` })).status, 401);
    assert.equal((await call("GET", "/api/legacy-protected", undefined, { Cookie: cookie })).status, 401);
  });

  await test("máximo N envíos por número por hora (inbound)", async () => {
    const { OTP_MAX_PER_PHONE_HOUR: H, OTP_MAX_PER_PHONE_DAY: D } = await import("../server/wa-auth/otp");
    const OTP_MAX_PER_PHONE_HOUR = Math.min(H, D); // el tope diario (5/24 h) es más estricto
    const before = sent.filter((s) => s.to === "+59176543210" && /^Tu código MICAA es/.test(s.text)).length;
    for (let i = 0; i < OTP_MAX_PER_PHONE_HOUR; i++) {
      advance(121_000);
      await issueViaInbound("59176543210");
    }
    const mid = sent.filter((s) => s.to === "+59176543210" && /^Tu código MICAA es/.test(s.text)).length;
    assert.equal(mid - before, OTP_MAX_PER_PHONE_HOUR);
    advance(121_000);
    await issueViaInbound("59176543210");
    const after = sent.filter((s) => s.to === "+59176543210" && /^Tu código MICAA es/.test(s.text)).length;
    assert.equal(after, mid, "no emite OTP nuevo al superar el cupo");
  });

  await test("5 intentos por código", async () => {
    advance(3600_000);
    await issueViaInbound("59160000001");
    const good = codeFromLastMessage();
    const bad = good === "999999" ? "888888" : "999999";
    for (let i = 0; i < 4; i++) {
      assert.equal((await call("POST", "/api/auth/wa/verify", { phone: "60000001", code: bad }, ip(3))).status, 400);
    }
    assert.equal((await call("POST", "/api/auth/wa/verify", { phone: "60000001", code: bad }, ip(3))).status, 429);
    assert.equal((await call("POST", "/api/auth/wa/verify", { phone: "60000001", code: good }, ip(3))).status, 429, "agotado aunque luego acierte");
  });

  await test("código vence a los 5 min", async () => {
    advance(121_000);
    await issueViaInbound("59160000002");
    const c = codeFromLastMessage();
    advance(5 * 60_000 + 1000);
    assert.equal((await call("POST", "/api/auth/wa/verify", { phone: "60000002", code: c }, ip(4))).status, 400);
  });

  await test("inbound no aplica límite por IP (solo responde a quien escribe)", async () => {
    advance(3600_000);
    const { OTP_MAX_PER_IP_HOUR } = await import("../server/wa-auth/otp");
    // Muchos inbound distintos no deben fallar por IP (webhook usa ip:null)
    for (let i = 0; i < Math.min(OTP_MAX_PER_IP_HOUR + 2, 5); i++) {
      await issueViaInbound(`59161000${String(i).padStart(3, "0")}`);
    }
    assert.ok(sent.some((s) => s.to === "+59161000000" && /^Tu código MICAA es/.test(s.text)));
  });

  await test("si Evolution falla en inbound, no deja código usable", async () => {
    advance(3600_000);
    failNext = true;
    const n = sent.length;
    await issueViaInbound("59162000000");
    assert.equal(sent.length, n, "no hubo envío exitoso");
    assert.equal((await call("POST", "/api/auth/wa/verify", { phone: "62000000", code: "123456" }, ip(6))).json.code, "NO_ACTIVE_CODE");
  });

  await test("teléfono inválido en request -> 400", async () => {
    const r = await call("POST", "/api/auth/wa/request", { phone: "123" }, ip(6));
    assert.equal(r.status, 400);
  });

  await test("webhook Evolution: 'Quiero mi código MICAA' (LID) responde con código al mismo número", async () => {
    advance(3600_000);
    const nowS = Math.floor(Date.now() / 1000);
    const payload = {
      event: "messages.upsert",
      instance: "precios-ferreterias",
      data: {
        key: { remoteJid: "163114402197598@lid", remoteJidAlt: "59177000111@s.whatsapp.net", fromMe: false, id: "ABC" },
        message: { conversation: "Quiero mi código MICAA" },
        messageType: "conversation",
        messageTimestamp: nowS,
      },
    };
    assert.equal((await call("POST", "/api/webhooks/evolution", payload)).status, 401, "sin token");
    const n = sent.length;
    const r = await call("POST", "/api/webhooks/evolution?token=hook-test-token", payload);
    assert.equal(r.status, 200);
    assert.equal(sent.length, n + 1);
    assert.equal(sent[sent.length - 1].to, "+59177000111");
    const v = await call("POST", "/api/auth/wa/verify", { phone: "77000111", code: codeFromLastMessage() }, ip(7));
    assert.equal(v.status, 200);
  });

  await test("webhook ignora grupos, fromMe y otros textos", async () => {
    const n = sent.length;
    const nowS = Math.floor(Date.now() / 1000);
    for (const data of [
      { key: { remoteJid: "120363360597848065@g.us", fromMe: false, participantAlt: "59170000001@s.whatsapp.net" }, message: { conversation: "Quiero mi código MICAA" }, messageTimestamp: nowS },
      { key: { remoteJid: "59170000002@s.whatsapp.net", fromMe: true }, message: { conversation: "Quiero mi código MICAA" }, messageTimestamp: nowS },
      { key: { remoteJid: "59170000003@s.whatsapp.net", fromMe: false }, message: { conversation: "Hola, precio del fierro" }, messageTimestamp: nowS },
    ]) {
      await call("POST", "/api/webhooks/evolution?token=hook-test-token", { event: "messages.upsert", instance: "precios-ferreterias", data });
    }
    assert.equal(sent.length, n);
  });

  await test("vincular WhatsApp a cuenta existente con correo/contraseña (código por inbound)", async () => {
    const legacy = jwt.sign({ userId: 1, username: "diego", email: "diego@example.com", role: "user" }, process.env.JWT_SECRET!, { expiresIn: "24h" });
    advance(121_000);
    const rq = await call("POST", "/api/auth/wa/link/request", { phone: "79999999" }, { Authorization: `Bearer ${legacy}`, ...ip(8) });
    assert.equal(rq.status, 403);
    assert.equal(rq.json.code, "USE_INBOUND");
    await issueViaInbound("59179999999");
    const lv = await call("POST", "/api/auth/wa/link/verify", { phone: "79999999", code: codeFromLastMessage() }, { Authorization: `Bearer ${legacy}`, ...ip(8) });
    assert.equal(lv.status, 200);
    assert.equal(users.users[0].phone, "+59179999999");
    advance(121_000);
    await issueViaInbound("59179999999");
    const v = await call("POST", "/api/auth/wa/verify", { phone: "79999999", code: codeFromLastMessage() }, ip(8));
    assert.equal(v.status, 200);
    assert.equal(v.json.user.id, 1);
    assert.equal(v.json.isNewUser, false);
    assert.equal((await call("GET", "/api/legacy-protected", undefined, { Authorization: `Bearer ${legacy}` })).status, 200);
  });

  await test("outbound: número de cuenta registrada recibe el código de MICAA", async () => {
    advance(25 * 3600_000);
    const n = sent.length;
    const r = await call("POST", "/api/auth/wa/request", { phone: "7666 6666" }, ip(9));
    assert.equal(r.status, 200);
    assert.equal(r.json.mode, "outbound");
    assert.equal(sent.length, n + 1);
    assert.equal(sent[sent.length - 1].to, "+59176666666");
    assert.match(sent[sent.length - 1].text, /^Tu código MICAA es \d{6}\./);
    assert.ok(!JSON.stringify(r.json).includes(codeFromLastMessage()), "la respuesta no trae el código");
    const v = await call("POST", "/api/auth/wa/verify", { phone: "76666666", code: codeFromLastMessage() }, ip(9));
    assert.equal(v.status, 200);
    assert.equal(v.json.user.id, 50);
  });

  await test("outbound: 1 código cada 2 min por número", async () => {
    advance(25 * 3600_000);
    const a = await call("POST", "/api/auth/wa/request", { phone: "76666666" }, ip(9));
    assert.equal(a.status, 200);
    const n = sent.length;
    const b = await call("POST", "/api/auth/wa/request", { phone: "76666666" }, ip(9));
    assert.equal(b.status, 429);
    assert.equal(b.json.code, "COOLDOWN");
    assert.equal(sent.length, n);
  });

  await test("outbound: máximo 5 códigos por número en 24 h", async () => {
    advance(25 * 3600_000);
    let ok = 0;
    for (let i = 0; i < 5; i++) {
      const r = await call("POST", "/api/auth/wa/request", { phone: "76666666" }, ip(9));
      if (r.status === 200) ok++;
      advance(3 * 60_000);
    }
    assert.equal(ok, 5);
    const n = sent.length;
    const r6 = await call("POST", "/api/auth/wa/request", { phone: "76666666" }, ip(9));
    assert.equal(r6.status, 429);
    assert.equal(sent.length, n);
  });

  await test("números no registrados siguen sin recibir outbound", async () => {
    advance(25 * 3600_000);
    const n = sent.length;
    const a = await call("POST", "/api/auth/wa/request", { phone: "79999911" }, ip(9));
    const b = await call("POST", "/api/auth/wa/request", { phone: "79999912" }, ip(9));
    assert.equal(a.status, 403, JSON.stringify(a.json));
    assert.equal(a.json.code, "USE_INBOUND", JSON.stringify(a.json));
    assert.equal(b.json.code, "USE_INBOUND", JSON.stringify(b.json));
    assert.equal(sent.length, n);
  });

  await test("login por WhatsApp de cuenta existente con teléfono sin verificar → queda verificado", async () => {
    advance(3600_000);
    await issueViaInbound("59176666666");
    const v = await call("POST", "/api/auth/wa/verify", { phone: "76666666", code: codeFromLastMessage() }, ip(20));
    assert.equal(v.status, 200);
    assert.equal(v.json.user.id, 50);
    assert.equal(v.json.user.phoneVerified, true);
    assert.equal(users.users.find((u) => u.id === 50)?.phoneVerified, true);
  });

  // Bug 2026-10-04 (Diego): "Abrir WhatsApp" desde otro WhatsApp → el código queda para el remitente y el
  // verify con el número escrito decía "incorrecto o vencido" aunque no pasaron 5 min.

  await test("bug OTP: código pedido por WhatsApp desde otro número → NO_ACTIVE_CODE explicativo (no 'vencido')", async () => {
    advance(3600_000);
    await call("POST", "/api/webhooks/evolution?token=hook-test-token", inbound("59177000222", "Quiero mi código MICAA"));
    assert.equal(sent[sent.length - 1].to, "+59177000222");
    const code = codeFromLastMessage();
    advance(30_000); // 30 s: lejos de los 5 min
    const v = await call("POST", "/api/auth/wa/verify", { phone: "77000333", code }, ip(30));
    assert.equal(v.status, 400);
    assert.equal(v.json.code, "NO_ACTIVE_CODE");
    assert.match(v.json.message, /otro WhatsApp/);
    // el código sigue vigente para el número que realmente escribió
    assert.equal((await call("POST", "/api/auth/wa/verify", { phone: "77000222", code }, ip(30))).status, 200);
  });

  await test("ref de 'Abrir WhatsApp': remitente distinto → PHONE_MISMATCH y useSender entra con ese número", async () => {
    advance(3600_000);
    const st = await call("POST", "/api/auth/wa/start", {}, ip(31));
    assert.equal(st.status, 200);
    assert.match(st.json.ref, /^[A-Z2-9]{5}$/);
    assert.ok(decodeURIComponent(st.json.waLink).includes(`(ref ${st.json.ref})`));
    await call("POST", "/api/webhooks/evolution?token=hook-test-token", inbound("59177000444", st.json.requestText));
    assert.equal(sent[sent.length - 1].to, "+59177000444");
    const code = codeFromLastMessage();
    const mis = await call("POST", "/api/auth/wa/verify", { phone: "77000555", code, ref: st.json.ref }, ip(31));
    assert.equal(mis.status, 409);
    assert.equal(mis.json.code, "PHONE_MISMATCH");
    assert.equal(mis.json.senderMasked, "+591******44");
    assert.ok(!JSON.stringify(mis.json).includes("77000444"), "no expone el número completo");
    const ok = await call("POST", "/api/auth/wa/verify", { phone: "77000555", code, ref: st.json.ref, useSender: true }, ip(31));
    assert.equal(ok.status, 200);
    assert.equal(ok.json.user.phone, "+59177000444");
  });

  await test("ref: mismo número → entra normal; ref inventada no cambia nada; vigente a los 4:59", async () => {
    advance(3600_000);
    const st = await call("POST", "/api/auth/wa/start", {}, ip(32));
    await call("POST", "/api/webhooks/evolution?token=hook-test-token", inbound("59177000666", `quiero mi codigo micaa ref ${st.json.ref.toLowerCase()}`));
    const code = codeFromLastMessage();
    advance(4 * 60_000 + 59_000);
    const bad = await call("POST", "/api/auth/wa/verify", { phone: "77000999", code, ref: "ZZZZZ", useSender: true }, ip(32));
    assert.equal(bad.status, 400, "ref desconocida: verifica contra el número escrito");
    const ok = await call("POST", "/api/auth/wa/verify", { phone: "77000666", code, ref: st.json.ref }, ip(32));
    assert.equal(ok.status, 200);
  });

  await test("logs sin códigos", async () => {
    const codes = sent.map((s) => /(\d{6})/.exec(s.text)?.[1]).filter(Boolean) as string[];
    assert.ok(codes.length > 0);
    for (const l of logs) for (const c of codes) assert.ok(!l.includes(c), `log contiene código: ${l}`);
  });

  server.close();
  console.log(`\n${passed} tests OK`);
})().catch((e) => {
  console.error(e);
  server.close();
  process.exit(1);
});
