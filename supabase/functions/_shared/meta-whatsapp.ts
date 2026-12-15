// Gedeelde logica voor Meta Lead Ads en WhatsApp Cloud API. Geen netwerk of database hierin:
// alles wat de buitenwereld raakt komt via de meegegeven afhankelijkheden, zodat het testbaar is.

const encoder = new TextEncoder();

export async function verifyMetaSignature(
  rawBody: string,
  header: string | null,
  appSecret: string,
): Promise<boolean> {
  if (!header || !appSecret || !header.startsWith("sha256=")) return false;
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(appSecret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const digest = new Uint8Array(await crypto.subtle.sign("HMAC", key, encoder.encode(rawBody)));
  const expected = Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
  const given = header.slice(7).toLowerCase();
  if (given.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ given.charCodeAt(i);
  return diff === 0;
}

/** Meta's GET-verificatie bij het instellen van een webhook. */
export function handleVerification(url: URL, verifyToken: string): Response {
  const mode = url.searchParams.get("hub.mode");
  const token = url.searchParams.get("hub.verify_token");
  const challenge = url.searchParams.get("hub.challenge") || "";
  if (
    verifyToken &&
    mode === "subscribe" &&
    token === verifyToken &&
    /^[\w-]{1,200}$/.test(challenge)
  ) {
    return new Response(challenge, { status: 200, headers: { "content-type": "text/plain" } });
  }
  return new Response("Forbidden", { status: 403 });
}

/** Nederlandse en internationale nummers naar WhatsApp-formaat (alleen cijfers, met landcode). */
export function normalizePhone(value: unknown, defaultCountry = "31"): string | null {
  let digits = String(value ?? "").trim();
  if (!digits) return null;
  const plus = digits.startsWith("+");
  digits = digits.replace(/\D/g, "");
  if (!plus) {
    if (digits.startsWith("00")) digits = digits.slice(2);
    else if (digits.startsWith("0")) digits = defaultCountry + digits.slice(1);
  }
  return /^[1-9][0-9]{7,14}$/.test(digits) ? digits : null;
}

export type LeadgenChange = {
  leadgen_id: string;
  page_id: string;
  form_id: string | null;
  ad_id: string | null;
};

export function parseLeadgenWebhook(body: unknown): LeadgenChange[] {
  const out: LeadgenChange[] = [];
  const entries = (body as { object?: string; entry?: unknown[] })?.entry;
  if ((body as { object?: string })?.object !== "page" || !Array.isArray(entries)) return out;
  for (const entry of entries.slice(0, 50)) {
    const changes = (entry as { changes?: unknown[] })?.changes;
    if (!Array.isArray(changes)) continue;
    for (const change of changes.slice(0, 50)) {
      const c = change as { field?: string; value?: Record<string, unknown> };
      if (c.field !== "leadgen" || !c.value) continue;
      const id = String(c.value.leadgen_id ?? "");
      const page = String(c.value.page_id ?? "");
      if (!/^[0-9]{3,40}$/.test(id) || !/^[0-9]{3,30}$/.test(page)) continue;
      const form = String(c.value.form_id ?? "");
      const ad = String(c.value.ad_id ?? "");
      out.push({
        leadgen_id: id,
        page_id: page,
        form_id: /^[0-9]{3,30}$/.test(form) ? form : null,
        ad_id: /^[0-9]{1,40}$/.test(ad) ? ad : null,
      });
    }
  }
  return out;
}

export type MetaLead = {
  id: string;
  created_time?: string;
  field_data?: { name: string; values?: string[] }[];
  custom_disclaimer_responses?: { checkbox_key?: string; is_checked?: string | boolean }[];
  campaign_name?: string;
  ad_name?: string;
  form_id?: string;
  platform?: string;
};

const FIELD_MAP: Record<string, string> = {
  full_name: "name",
  first_name: "first_name",
  last_name: "last_name",
  email: "email",
  phone_number: "phone",
  company_name: "company_name",
  city: "city",
  zip_code: "postal_code",
  post_code: "postal_code",
  postal_code: "postal_code",
};

/** Zet Meta's field_data om naar ons leadformaat. Onbekende vragen komen in answers. */
export function mapMetaLead(lead: MetaLead) {
  const out: Record<string, unknown> = { source_ref: lead.id };
  const answers: Record<string, string> = {};
  for (const field of (lead.field_data || []).slice(0, 60)) {
    const value = (field.values || []).join(", ").trim().slice(0, 1000);
    if (!value) continue;
    const key = FIELD_MAP[field.name];
    if (key) out[key] = value;
    else answers[field.name.replace(/[_?]+/g, " ").trim().slice(0, 80) || "vraag"] = value;
  }
  if (!out.name && (out.first_name || out.last_name))
    out.name = [out.first_name, out.last_name].filter(Boolean).join(" ");
  delete out.first_name;
  delete out.last_name;
  if (typeof out.email === "string") out.email = out.email.toLowerCase();
  const phone = normalizePhone(out.phone);
  if (out.phone && phone) out.phone = phone;
  if (Object.keys(answers).length) out.answers = answers;
  out.consent_contact = (lead.custom_disclaimer_responses || []).some(
    (r) => r.is_checked === true || r.is_checked === "1" || r.is_checked === "true",
  );
  if (lead.campaign_name) out.campaign = String(lead.campaign_name).slice(0, 200);
  if (lead.form_id) out.form_id = lead.form_id;
  return out;
}

export type Route = {
  target: "VEDANTIX" | "CLIENT";
  site_slug: string | null;
  whatsapp_followup: boolean;
  label: string;
};

export type MetaDeps = {
  appSecret: string;
  verifyToken: string;
  claim(change: LeadgenChange): Promise<boolean>;
  resolveRoute(pageId: string, formId: string | null): Promise<Route | null>;
  fetchLead(leadgenId: string): Promise<MetaLead>;
  storeVedantix(lead: Record<string, unknown>): Promise<string | null>;
  storeClient(siteSlug: string, lead: Record<string, unknown>): Promise<string | null>;
  finish(
    leadgenId: string,
    status: "STORED" | "UNROUTED" | "FAILED",
    route: Route | null,
    ids: { client?: string | null; sales?: string | null },
    error?: string,
  ): Promise<void>;
  followUp?(input: {
    phone: string;
    firstName: string;
    route: Route;
    clientLeadId: string | null;
    salesLeadId: string | null;
  }): Promise<void>;
};

export function createMetaLeadWebhook(deps: MetaDeps) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method === "GET") return handleVerification(url, deps.verifyToken);
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const raw = await request.text();
    if (raw.length > 262_144) return new Response("Too large", { status: 413 });
    if (
      !(await verifyMetaSignature(raw, request.headers.get("x-hub-signature-256"), deps.appSecret))
    ) {
      return new Response("Invalid signature", { status: 401 });
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return new Response("Bad request", { status: 400 });
    }

    let failed = 0;
    for (const change of parseLeadgenWebhook(body)) {
      let route: Route | null = null;
      try {
        if (!(await deps.claim(change))) continue; // al opgeslagen
        route = await deps.resolveRoute(change.page_id, change.form_id);
        if (!route) {
          await deps.finish(
            change.leadgen_id,
            "UNROUTED",
            null,
            {},
            "Geen route voor deze pagina/dit formulier",
          );
          continue;
        }
        const lead = mapMetaLead(await deps.fetchLead(change.leadgen_id));
        if (!lead.form_id && change.form_id) lead.form_id = change.form_id;
        let clientId: string | null = null;
        let salesId: string | null = null;
        if (route.target === "CLIENT" && route.site_slug)
          clientId = await deps.storeClient(route.site_slug, lead);
        else salesId = await deps.storeVedantix(lead);
        await deps.finish(change.leadgen_id, "STORED", route, { client: clientId, sales: salesId });
        if (
          route.whatsapp_followup &&
          lead.consent_contact &&
          typeof lead.phone === "string" &&
          deps.followUp
        ) {
          const firstName =
            String(lead.name || "")
              .split(/\s+/)[0]
              ?.slice(0, 40) || "daar";
          try {
            await deps.followUp({
              phone: lead.phone,
              firstName,
              route,
              clientLeadId: clientId,
              salesLeadId: salesId,
            });
          } catch {
            /* gelogd in followUp */
          }
        }
      } catch (error) {
        failed++;
        const message = error instanceof Error ? error.message : "Onbekende fout";
        try {
          await deps.finish(change.leadgen_id, "FAILED", route, {}, message);
        } catch {
          /* niets meer te doen */
        }
      }
    }
    // 500 laat Meta het later opnieuw proberen; geslaagde leads worden dan overgeslagen (claim).
    return new Response(failed ? "Partial failure" : "OK", { status: failed ? 500 : 200 });
  };
}

export type WhatsAppSendDeps = {
  fetch: typeof fetch;
  token: string;
  phoneNumberId: string;
  graphVersion: string;
};

export async function sendWhatsAppTemplate(
  deps: WhatsAppSendDeps,
  to: string,
  template: string,
  language: string,
  bodyParams: string[],
) {
  const response = await deps.fetch(
    `https://graph.facebook.com/${deps.graphVersion}/${deps.phoneNumberId}/messages`,
    {
      method: "POST",
      headers: { authorization: `Bearer ${deps.token}`, "content-type": "application/json" },
      body: JSON.stringify({
        messaging_product: "whatsapp",
        to,
        type: "template",
        template: {
          name: template,
          language: { code: language },
          components: bodyParams.length
            ? [{ type: "body", parameters: bodyParams.map((text) => ({ type: "text", text })) }]
            : [],
        },
      }),
    },
  );
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message =
      (data as { error?: { message?: string } })?.error?.message || `HTTP ${response.status}`;
    throw new Error(`WhatsApp: ${message}`.slice(0, 300));
  }
  const id = (data as { messages?: { id?: string }[] })?.messages?.[0]?.id;
  return id || null;
}

export type WhatsAppEvent =
  | {
      kind: "status";
      wa_message_id: string;
      status: "SENT" | "DELIVERED" | "READ" | "FAILED";
      error?: string;
    }
  | { kind: "message"; wa_message_id: string; phone: string; body: string };

export function parseWhatsAppWebhook(body: unknown): WhatsAppEvent[] {
  const out: WhatsAppEvent[] = [];
  const b = body as { object?: string; entry?: unknown[] };
  if (b?.object !== "whatsapp_business_account" || !Array.isArray(b.entry)) return out;
  for (const entry of b.entry.slice(0, 50)) {
    for (const change of ((entry as { changes?: unknown[] }).changes || []).slice(0, 50)) {
      const value = (change as { field?: string; value?: Record<string, unknown> }).value;
      if ((change as { field?: string }).field !== "messages" || !value) continue;
      for (const s of ((value.statuses as Record<string, unknown>[]) || []).slice(0, 100)) {
        const status = String(s.status || "").toUpperCase();
        if (!["SENT", "DELIVERED", "READ", "FAILED"].includes(status) || !s.id) continue;
        const err = (s.errors as { title?: string; message?: string }[] | undefined)?.[0];
        out.push({
          kind: "status",
          wa_message_id: String(s.id).slice(0, 200),
          status: status as "SENT",
          error: err ? String(err.message || err.title).slice(0, 300) : undefined,
        });
      }
      for (const m of ((value.messages as Record<string, unknown>[]) || []).slice(0, 100)) {
        const phone = normalizePhone("+" + String(m.from || ""));
        if (!phone || !m.id) continue;
        const type = String(m.type || "");
        const text =
          type === "text"
            ? String((m.text as { body?: string })?.body || "")
            : type === "button"
              ? String((m.button as { text?: string })?.text || "")
              : type === "interactive"
                ? String(
                    (
                      (m.interactive as Record<string, { title?: string }>)?.button_reply ||
                      (m.interactive as Record<string, { title?: string }>)?.list_reply
                    )?.title || "",
                  )
                : `[${type || "bericht"}]`;
        out.push({
          kind: "message",
          wa_message_id: String(m.id).slice(0, 200),
          phone,
          body: text.slice(0, 4096),
        });
      }
    }
  }
  return out;
}

export type WhatsAppWebhookDeps = {
  appSecret: string;
  verifyToken: string;
  updateStatus(
    waId: string,
    status: "SENT" | "DELIVERED" | "READ" | "FAILED",
    error?: string,
  ): Promise<void>;
  storeInbound(message: { wa_message_id: string; phone: string; body: string }): Promise<void>;
};

export function createWhatsAppWebhook(deps: WhatsAppWebhookDeps) {
  return async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    if (request.method === "GET") return handleVerification(url, deps.verifyToken);
    if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
    const raw = await request.text();
    if (raw.length > 262_144) return new Response("Too large", { status: 413 });
    if (
      !(await verifyMetaSignature(raw, request.headers.get("x-hub-signature-256"), deps.appSecret))
    ) {
      return new Response("Invalid signature", { status: 401 });
    }
    let body: unknown;
    try {
      body = JSON.parse(raw);
    } catch {
      return new Response("Bad request", { status: 400 });
    }
    let failed = 0;
    for (const event of parseWhatsAppWebhook(body)) {
      try {
        if (event.kind === "status")
          await deps.updateStatus(event.wa_message_id, event.status, event.error);
        else await deps.storeInbound(event);
      } catch {
        failed++;
      }
    }
    return new Response(failed ? "Partial failure" : "OK", { status: failed ? 500 : 200 });
  };
}
