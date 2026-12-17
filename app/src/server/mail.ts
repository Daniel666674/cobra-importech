import "server-only";
import { and, desc, eq, gte } from "drizzle-orm";
import type { Db } from "@/db";
import nodemailer from "nodemailer";
import { clients, sales, settings, users } from "@/db/schema";
import { buildReceiptPdf } from "@/server/receipt-pdf";
import { esc, logFeed, type Actor } from "@/server/core";
import { fmt } from "@/lib/format";
import { cfgForBranch } from "@/lib/sedes";

/**
 * El correo sale por Gmail (GMAIL_USER + GMAIL_APP_PASSWORD, una «contraseña de aplicación») o, si no están, por Resend
 * (RESEND_API_KEY + MAIL_FROM, p. ej. "Mi tienda <ventas@mitienda.co>").
 */
const gmail = () => (process.env.GMAIL_USER && process.env.GMAIL_APP_PASSWORD ? { user: process.env.GMAIL_USER.trim(), pass: process.env.GMAIL_APP_PASSWORD.replace(/\s+/g, "") } : null);
export const mailConfigured = () => !!gmail() || (!!process.env.RESEND_API_KEY && !!process.env.MAIL_FROM);
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export type SendResult = { ok: true; to: string } | { ok: false; error: string; retry?: boolean };
type Msg = { fromName: string; to: string; subject: string; html: string; replyTo?: string; file: { name: string; data: Uint8Array } };

/** Solo para pruebas: reemplaza el envío real. */
let override: ((m: Msg) => Promise<void>) | null = null;
export const __setMailTransport = (fn: ((m: Msg) => Promise<void>) | null) => { override = fn; };
const forceConfigured = () => !!override;

async function deliver(m: Msg) {
  if (override) return override(m);
  const g = gmail();
  if (g) {
    const tr = nodemailer.createTransport({ host: "smtp.gmail.com", port: 465, secure: true, auth: g, connectionTimeout: 15_000, socketTimeout: 20_000 });
    await tr.sendMail({ from: { name: m.fromName, address: g.user }, to: m.to, subject: m.subject, html: m.html, replyTo: m.replyTo, attachments: [{ filename: m.file.name, content: Buffer.from(m.file.data), contentType: "application/pdf" }] });
    return;
  }
  const r = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.RESEND_API_KEY}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from: process.env.MAIL_FROM, to: [m.to], subject: m.subject, html: m.html, ...(m.replyTo ? { reply_to: m.replyTo } : {}), attachments: [{ filename: m.file.name, content: Buffer.from(m.file.data).toString("base64") }] }),
    signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) throw new Error(`${r.status} ${(await r.text()).slice(0, 160)}`);
}

/** Un intento: genera el comprobante en PDF, lo envía y deja el resultado anotado en la venta. Nunca lanza. */
export async function sendReceiptEmail(db: Db, saleId: string, opts: { to?: string; by?: Actor | null } = {}): Promise<SendResult> {
  let to = "";
  try {
    if (!mailConfigured() && !forceConfigured()) return { ok: false, error: "El servicio de correo no está configurado todavía" };
    const [s] = await db.select().from(sales).where(eq(sales.id, saleId));
    if (!s) return { ok: false, error: "Venta no encontrada" };
    const [cfg0] = await db.select().from(settings).limit(1);
    const cfg = cfgForBranch(cfg0, s.branch);
    const [client] = s.client ? await db.select().from(clients).where(eq(clients.id, s.client)) : [];
    to = (opts.to ?? client?.email ?? "").trim();
    if (!EMAIL.test(to)) return { ok: false, error: "El cliente no tiene un correo válido" };
    const [u] = await db.select().from(users).where(eq(users.id, s.by));
    const pdf = await buildReceiptPdf(s, cfg0, client ?? null, u?.name ?? "—");
    const name = client?.name?.split(" ")[0] ?? "";
    const title = cfg.invTitle || "Comprobante de venta";
    const sede = (cfg0.branches ?? []).length ? (s.branch || cfg0.branch) : "";
    const contact = [cfg.phone, cfg.whatsapp && `WhatsApp ${cfg.whatsapp}`, [cfg.address, cfg.city].filter(Boolean).join(", "), cfg0.email].filter(Boolean).join(" · ");
    const html = `<div style="font-family:Arial,sans-serif;color:#111827;max-width:520px"><h2 style="margin:0 0 8px">${esc(cfg.name)}${sede ? ` <span style="font-weight:400;color:#6b7280">· ${esc(sede)}</span>` : ""}</h2><p>Hola${name ? " " + esc(name) : ""}, gracias por tu compra.</p><p>Adjuntamos tu <b>${esc(title.toLowerCase())} ${esc(s.no)}</b> por <b>${fmt(s.total)}</b>. Guárdalo: lo necesitas para hacer efectiva la garantía.</p>${cfg.footer ? `<p style="color:#6b7280">${esc(cfg.footer)}</p>` : ""}<p style="color:#6b7280;font-size:12px">${esc(contact)}</p><p style="color:#9ca3af;font-size:11px">Si no quieres recibir tus comprobantes por correo, responde este mensaje con la palabra NO.</p></div>`;
    const subject = `${title} ${s.no} · ${cfg.name}${sede ? " " + sede : ""}`;
    const replyTo = EMAIL.test(cfg0.email) ? cfg0.email : undefined;
    await deliver({ fromName: cfg.name, to, subject, html, replyTo, file: { name: `Comprobante ${s.no}.pdf`, data: pdf } });
    await db.update(sales).set({ mailStatus: "sent", mailTo: to, mailAt: Date.now(), mailTries: s.mailTries + 1, mailError: "" }).where(eq(sales.id, saleId));
    await logFeed(db, opts.by ?? null, "fe", "📧", `Comprobante <b>${esc(s.no)}</b> enviado por correo a ${esc(to)}`);
    return { ok: true, to };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    try {
      const [s] = await db.select({ no: sales.no, tries: sales.mailTries }).from(sales).where(eq(sales.id, saleId));
      if (s) await db.update(sales).set({ mailStatus: "failed", mailTo: to, mailTries: s.tries + 1, mailError: msg.slice(0, 200) }).where(eq(sales.id, saleId));
      await logFeed(db, opts.by ?? null, "owner", "⚠️", `No se pudo enviar por correo el comprobante ${esc(s?.no ?? saleId)}: ${esc(msg.slice(0, 160))}`);
    } catch { /* sin registro */ }
    return { ok: false, error: msg, retry: true };
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Envío automático de una venta recién hecha: omite si no hay correo o el cliente no quiere recibirlos
 * (queda anotado) y, si el envío falla, reintenta (por defecto a los 8 s y a los 30 s).
 */
export async function sendReceiptAuto(db: Db, saleId: string, by: Actor | null, waits: number[] = [8_000, 30_000]): Promise<SendResult | { ok: false; skipped: string; error: string }> {
  if (!mailConfigured() && !forceConfigured()) return { ok: false, skipped: "sin-servicio", error: "El servicio de correo no está configurado todavía" };
  const [s] = await db.select().from(sales).where(eq(sales.id, saleId));
  if (!s || s.mailStatus === "sent") return { ok: false, skipped: "ya", error: "Ya se envió" };
  const [client] = s.client ? await db.select().from(clients).where(eq(clients.id, s.client)) : [];
  const why = !client ? "Venta de mostrador, sin cliente" : client.noMail ? "El cliente pidió no recibir correos" : !EMAIL.test(client.email.trim()) ? "El cliente no tiene correo" : "";
  if (why) {
    await db.update(sales).set({ mailStatus: "skipped", mailError: why }).where(eq(sales.id, saleId));
    return { ok: false, skipped: "cliente", error: why };
  }
  let r = await sendReceiptEmail(db, saleId, { by });
  for (const w of waits) {
    if (r.ok) break;
    await sleep(w);
    r = await sendReceiptEmail(db, saleId, { by });
  }
  return r;
}

/** Reintenta los comprobantes que fallaron en los últimos 30 días (máx. 25 por vez). */
export async function retryFailedMail(db: Db, by: Actor | null) {
  const rows = await db.select({ id: sales.id }).from(sales).where(and(eq(sales.mailStatus, "failed"), gte(sales.t, Date.now() - 30 * 86_400_000))).orderBy(desc(sales.t)).limit(25);
  let ok = 0;
  for (const r of rows) if ((await sendReceiptEmail(db, r.id, { by })).ok) ok++;
  return { tried: rows.length, ok };
}

/** Desde cuándo se muestran los correos en la pantalla «Correos enviados». */
export const mailSince = (days = 60) => Date.now() - days * 86_400_000;
