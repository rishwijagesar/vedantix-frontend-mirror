import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import {
  createMetaLeadWebhook,
  sendWhatsAppTemplate,
  type MetaLead,
} from "../_shared/meta-whatsapp.ts";

const env = (name: string, fallback = "") => Deno.env.get(name) || fallback;
const GRAPH = env("META_GRAPH_VERSION", "v21.0");
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false },
});

async function rpc<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await db.rpc(name, args);
  if (error) throw new Error(error.message);
  return data as T;
}

const whatsappReady = Boolean(
  env("WHATSAPP_TOKEN") && env("WHATSAPP_PHONE_NUMBER_ID") && env("WHATSAPP_TEMPLATE_NAME"),
);

Deno.serve(
  createMetaLeadWebhook({
    appSecret: env("META_APP_SECRET"),
    verifyToken: env("META_VERIFY_TOKEN"),
    claim: (c) =>
      rpc<boolean>("meta_claim_lead_event", {
        p_leadgen_id: c.leadgen_id,
        p_page_id: c.page_id,
        p_form_id: c.form_id,
        p_ad_id: c.ad_id,
      }),
    resolveRoute: async (page, form) => {
      const rows = await rpc<
        {
          target: "VEDANTIX" | "CLIENT";
          site_slug: string | null;
          whatsapp_followup: boolean;
          label: string;
        }[]
      >("meta_resolve_lead_route", { p_page_id: page, p_form_id: form });
      return rows?.[0] || null;
    },
    fetchLead: async (id) => {
      const token = env("META_GRAPH_TOKEN");
      if (!token) throw new Error("META_GRAPH_TOKEN ontbreekt");
      const fields =
        "created_time,field_data,custom_disclaimer_responses,campaign_name,ad_name,form_id,platform";
      const res = await fetch(`https://graph.facebook.com/${GRAPH}/${id}?fields=${fields}`, {
        headers: { authorization: `Bearer ${token}` },
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok)
        throw new Error(
          `Meta: ${(data as { error?: { message?: string } })?.error?.message || res.status}`.slice(
            0,
            300,
          ),
        );
      return data as MetaLead;
    },
    storeVedantix: (lead) => rpc<string | null>("meta_store_vedantix_lead", { p_lead: lead }),
    storeClient: (site, lead) =>
      rpc<string | null>("meta_store_client_lead", { p_site_slug: site, p_lead: lead }),
    finish: async (id, status, route, ids, error) => {
      await rpc("meta_finish_lead_event", {
        p_leadgen_id: id,
        p_status: status,
        p_target: route?.target ?? null,
        p_site_slug: route?.site_slug ?? null,
        p_client_lead_id: ids.client ?? null,
        p_sales_lead_id: ids.sales ?? null,
        p_error: error ?? null,
      });
    },
    followUp: whatsappReady
      ? async ({ phone, firstName, route, clientLeadId, salesLeadId }) => {
          const template = env("WHATSAPP_TEMPLATE_NAME");
          const base = {
            direction: "OUT",
            phone,
            template_name: template,
            client_lead_id: clientLeadId,
            sales_lead_id: salesLeadId,
            site_slug: route.site_slug,
          };
          try {
            const waId = await sendWhatsAppTemplate(
              {
                fetch,
                token: env("WHATSAPP_TOKEN"),
                phoneNumberId: env("WHATSAPP_PHONE_NUMBER_ID"),
                graphVersion: GRAPH,
              },
              phone,
              template,
              env("WHATSAPP_TEMPLATE_LANG", "nl"),
              [firstName],
            );
            await db
              .from("whatsapp_messages")
              .insert({ ...base, wa_message_id: waId, status: "SENT" });
            await rpc("whatsapp_log_activity", {
              p_client_lead_id: clientLeadId,
              p_sales_lead_id: salesLeadId,
              p_body: `WhatsApp-sjabloon "${template}" verstuurd.`,
              p_metadata: { wa_message_id: waId },
            });
          } catch (error) {
            const message = error instanceof Error ? error.message : "Onbekende fout";
            await db
              .from("whatsapp_messages")
              .insert({ ...base, status: "FAILED", error: message.slice(0, 500) });
            await rpc("whatsapp_log_activity", {
              p_client_lead_id: clientLeadId,
              p_sales_lead_id: salesLeadId,
              p_body: `WhatsApp-bericht mislukt: ${message}`,
              p_metadata: {},
            });
          }
        }
      : undefined,
  }),
);
