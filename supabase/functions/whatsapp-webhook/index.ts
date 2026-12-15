import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { createWhatsAppWebhook } from "../_shared/meta-whatsapp.ts";

const env = (name: string, fallback = "") => Deno.env.get(name) || fallback;
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"), {
  auth: { persistSession: false },
});

Deno.serve(
  createWhatsAppWebhook({
    appSecret: env("META_APP_SECRET"),
    verifyToken: env("META_VERIFY_TOKEN"),
    updateStatus: async (waId, status, error) => {
      const { error: e } = await db.rpc("whatsapp_update_status", {
        p_wa_message_id: waId,
        p_status: status,
        p_error: error ?? null,
      });
      if (e) throw new Error(e.message);
    },
    storeInbound: async ({ wa_message_id, phone, body }) => {
      const { data: found, error: findError } = await db.rpc("whatsapp_find_lead", {
        p_phone: phone,
      });
      if (findError) throw new Error(findError.message);
      const link = found?.[0] || { client_lead_id: null, site_slug: null, sales_lead_id: null };
      const { error } = await db.from("whatsapp_messages").upsert(
        {
          direction: "IN",
          wa_message_id,
          phone,
          body,
          status: "RECEIVED",
          client_lead_id: link.client_lead_id,
          sales_lead_id: link.sales_lead_id,
          site_slug: link.site_slug,
        },
        { onConflict: "wa_message_id", ignoreDuplicates: true },
      );
      if (error) throw new Error(error.message);
      if (link.client_lead_id || link.sales_lead_id) {
        await db.rpc("whatsapp_log_activity", {
          p_client_lead_id: link.client_lead_id,
          p_sales_lead_id: link.sales_lead_id,
          p_body: `WhatsApp-antwoord: ${body}`,
          p_metadata: { wa_message_id },
        });
      }
    },
  }),
);
