import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import {
  createMetaLeadWebhook,
  createWhatsAppWebhook,
  mapMetaLead,
  normalizePhone,
  parseWhatsAppWebhook,
  sendWhatsAppTemplate,
  type MetaDeps,
} from "../../supabase/functions/_shared/meta-whatsapp.ts";

const SECRET = "app-secret";
const sign = (raw: string) => "sha256=" + createHmac("sha256", SECRET).update(raw).digest("hex");
const post = (body: unknown, signature?: string) => {
  const raw = JSON.stringify(body);
  return new Request("https://x.test/meta", {
    method: "POST",
    headers: { "x-hub-signature-256": signature ?? sign(raw) },
    body: raw,
  });
};
const leadgen = (id = "9001", page = "111", form = "555") => ({
  object: "page",
  entry: [
    {
      changes: [
        { field: "leadgen", value: { leadgen_id: id, page_id: page, form_id: form, ad_id: "42" } },
      ],
    },
  ],
});
const metaLead = {
  id: "9001",
  form_id: "555",
  campaign_name: "Bedrijfsscan",
  field_data: [
    { name: "full_name", values: ["Rishwi Jagesar"] },
    { name: "email", values: ["RISHWI@Example.NL"] },
    { name: "phone_number", values: ["06 1234 5678"] },
    { name: "hoeveel_medewerkers?", values: ["10-50"] },
  ],
  custom_disclaimer_responses: [{ checkbox_key: "wa", is_checked: "1" }],
};

function deps(over: Partial<MetaDeps> = {}) {
  const log: string[] = [];
  const d: MetaDeps = {
    appSecret: SECRET,
    verifyToken: "verify-me",
    claim: async () => true,
    resolveRoute: async () => ({
      target: "VEDANTIX",
      site_slug: null,
      whatsapp_followup: true,
      label: "x",
    }),
    fetchLead: async () => metaLead,
    storeVedantix: async (lead) => {
      log.push("vedantix:" + lead.email);
      return "sales-1";
    },
    storeClient: async (site) => {
      log.push("client:" + site);
      return "client-1";
    },
    finish: async (id, status, _r, _ids, err) => {
      log.push(`finish:${id}:${status}${err ? ":" + err : ""}`);
    },
    followUp: async (i) => {
      log.push(`wa:${i.phone}:${i.firstName}`);
    },
    ...over,
  };
  return { d, log };
}

test("maps Meta fields, consent and phone", () => {
  const lead = mapMetaLead(metaLead);
  assert.deepEqual(lead, {
    source_ref: "9001",
    name: "Rishwi Jagesar",
    email: "rishwi@example.nl",
    phone: "31612345678",
    answers: { "hoeveel medewerkers": "10-50" },
    consent_contact: true,
    campaign: "Bedrijfsscan",
    form_id: "555",
  });
  assert.equal(normalizePhone("+44 7700 900123"), "447700900123");
  assert.equal(normalizePhone("0031612345678"), "31612345678");
  assert.equal(normalizePhone("12"), null);
});

test("GET verification echoes challenge only with the right token", async () => {
  const { d } = deps();
  const handler = createMetaLeadWebhook(d);
  const ok = await handler(
    new Request(
      "https://x.test/?hub.mode=subscribe&hub.verify_token=verify-me&hub.challenge=abc123",
    ),
  );
  assert.equal(ok.status, 200);
  assert.equal(await ok.text(), "abc123");
  assert.equal(
    (
      await handler(
        new Request("https://x.test/?hub.mode=subscribe&hub.verify_token=nope&hub.challenge=abc"),
      )
    ).status,
    403,
  );
});

test("rejects bad signatures before doing anything", async () => {
  const { d, log } = deps();
  const res = await createMetaLeadWebhook(d)(post(leadgen(), "sha256=" + "0".repeat(64)));
  assert.equal(res.status, 401);
  assert.deepEqual(log, []);
});

test("stores a Vedantix lead and sends WhatsApp follow-up with consent", async () => {
  const { d, log } = deps();
  const res = await createMetaLeadWebhook(d)(post(leadgen()));
  assert.equal(res.status, 200);
  assert.deepEqual(log, [
    "vedantix:rishwi@example.nl",
    "finish:9001:STORED",
    "wa:31612345678:Rishwi",
  ]);
});

test("client route, no follow-up without consent or when disabled", async () => {
  const { d, log } = deps({
    resolveRoute: async () => ({
      target: "CLIENT",
      site_slug: "naturehealing",
      whatsapp_followup: true,
      label: "x",
    }),
    fetchLead: async () => ({ ...metaLead, custom_disclaimer_responses: [] }),
  });
  await createMetaLeadWebhook(d)(post(leadgen()));
  assert.deepEqual(log, ["client:naturehealing", "finish:9001:STORED"]);
});

test("duplicates are skipped, unrouted logged, failures return 500 for retry", async () => {
  const dup = deps({ claim: async () => false });
  assert.equal((await createMetaLeadWebhook(dup.d)(post(leadgen()))).status, 200);
  assert.deepEqual(dup.log, []);
  const unrouted = deps({ resolveRoute: async () => null });
  await createMetaLeadWebhook(unrouted.d)(post(leadgen()));
  assert.match(unrouted.log[0], /finish:9001:UNROUTED/);
  const broken = deps({
    fetchLead: async () => {
      throw new Error("Meta: token verlopen");
    },
  });
  const res = await createMetaLeadWebhook(broken.d)(post(leadgen()));
  assert.equal(res.status, 500);
  assert.deepEqual(broken.log, ["finish:9001:FAILED:Meta: token verlopen"]);
});

test("ignores non-leadgen payloads", async () => {
  const { d, log } = deps();
  assert.equal(
    (
      await createMetaLeadWebhook(d)(
        post({ object: "page", entry: [{ changes: [{ field: "feed", value: {} }] }] }),
      )
    ).status,
    200,
  );
  assert.deepEqual(log, []);
});

test("sends a WhatsApp template with the first name", async () => {
  let sent: any;
  const fakeFetch = (async (url: string, init: RequestInit) => {
    sent = {
      url,
      body: JSON.parse(String(init.body)),
      auth: (init.headers as Record<string, string>).authorization,
    };
    return new Response(JSON.stringify({ messages: [{ id: "wamid.X" }] }), { status: 200 });
  }) as unknown as typeof fetch;
  const id = await sendWhatsAppTemplate(
    { fetch: fakeFetch, token: "t", phoneNumberId: "123", graphVersion: "v21.0" },
    "31612345678",
    "lead_opvolging",
    "nl",
    ["Rishwi"],
  );
  assert.equal(id, "wamid.X");
  assert.equal(sent.url, "https://graph.facebook.com/v21.0/123/messages");
  assert.equal(sent.auth, "Bearer t");
  assert.deepEqual(sent.body.template.components[0].parameters, [{ type: "text", text: "Rishwi" }]);
  const failing = (async () =>
    new Response(JSON.stringify({ error: { message: "Template not approved" } }), {
      status: 400,
    })) as unknown as typeof fetch;
  await assert.rejects(
    sendWhatsAppTemplate(
      { fetch: failing, token: "t", phoneNumberId: "1", graphVersion: "v21.0" },
      "316",
      "x",
      "nl",
      [],
    ),
    /Template not approved/,
  );
});

test("WhatsApp webhook routes statuses and replies", async () => {
  const events: string[] = [];
  const handler = createWhatsAppWebhook({
    appSecret: SECRET,
    verifyToken: "v",
    updateStatus: async (id, status) => {
      events.push(`status:${id}:${status}`);
    },
    storeInbound: async (m) => {
      events.push(`in:${m.phone}:${m.body}`);
    },
  });
  const body = {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            field: "messages",
            value: {
              statuses: [{ id: "wamid.X", status: "read" }],
              messages: [
                {
                  id: "wamid.Y",
                  from: "31612345678",
                  type: "text",
                  text: { body: "Ja graag, bel me morgen" },
                },
              ],
            },
          },
        ],
      },
    ],
  };
  assert.equal((await handler(post(body))).status, 200);
  assert.deepEqual(events, ["status:wamid.X:READ", "in:31612345678:Ja graag, bel me morgen"]);
  assert.equal((await handler(post(body, "sha256=00"))).status, 401);
  assert.deepEqual(parseWhatsAppWebhook({ object: "page" }), []);
});
