import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Megaphone, Trash2 } from "lucide-react";
import { supabase } from "@/lib/supabase";
import type { PortalSite } from "@/portal/portal-data";

type MetaRoute = {
  id: string;
  page_id: string;
  form_id: string | null;
  target: "VEDANTIX" | "CLIENT";
  site_slug: string | null;
  label: string;
  whatsapp_followup: boolean;
  active: boolean;
};
type MetaEvent = {
  id: string;
  leadgen_id: string;
  status: "RECEIVED" | "STORED" | "UNROUTED" | "FAILED";
  target: string | null;
  site_slug: string | null;
  error: string | null;
  attempts: number;
  created_at: string;
};

const STATUS_LABEL: Record<MetaEvent["status"], string> = {
  RECEIVED: "Ontvangen",
  STORED: "Opgeslagen",
  UNROUTED: "Geen route",
  FAILED: "Mislukt",
};
const WEBHOOK = "https://zxnexwqvoznmirajhgxj.supabase.co/functions/v1/meta-lead-webhook";

export default function MetaLeadRoutesPanel({ sites }: { sites: PortalSite[] }) {
  const [routes, setRoutes] = useState<MetaRoute[]>([]);
  const [events, setEvents] = useState<MetaEvent[]>([]);
  const [form, setForm] = useState({
    page_id: "",
    form_id: "",
    target: "VEDANTIX",
    label: "Bedrijfsscan",
    whatsapp: true,
  });
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const [r, e] = await Promise.all([
      supabase
        .from("meta_lead_routes")
        .select("id, page_id, form_id, target, site_slug, label, whatsapp_followup, active")
        .order("created_at"),
      supabase
        .from("meta_lead_events")
        .select("id, leadgen_id, status, target, site_slug, error, attempts, created_at")
        .order("created_at", { ascending: false })
        .limit(20),
    ]);
    if (r.error || e.error) setMessage("Meta-instellingen konden niet worden geladen.");
    setRoutes((r.data || []) as MetaRoute[]);
    setEvents((e.data || []) as MetaEvent[]);
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function add(event: FormEvent) {
    event.preventDefault();
    setMessage("");
    const page = form.page_id.trim();
    const formId = form.form_id.trim();
    if (!/^[0-9]{3,30}$/.test(page) || (formId && !/^[0-9]{3,30}$/.test(formId))) {
      setMessage("Pagina-ID en formulier-ID bestaan alleen uit cijfers.");
      return;
    }
    const isClient = form.target !== "VEDANTIX";
    const { error } = await supabase.from("meta_lead_routes").insert({
      page_id: page,
      form_id: formId || null,
      target: isClient ? "CLIENT" : "VEDANTIX",
      site_slug: isClient ? form.target : null,
      label: form.label.trim() || "Meta-leadformulier",
      whatsapp_followup: form.whatsapp,
    });
    if (error)
      setMessage(
        error.message.includes("duplicate")
          ? "Deze pagina/formulier-combinatie bestaat al."
          : "Route kon niet worden opgeslagen.",
      );
    else setForm((f) => ({ ...f, page_id: "", form_id: "" }));
    await load();
  }

  async function update(id: string, patch: Partial<MetaRoute>) {
    const { error } = await supabase.from("meta_lead_routes").update(patch).eq("id", id);
    if (error) setMessage("Wijzigen mislukt.");
    await load();
  }

  async function remove(id: string) {
    if (
      !window.confirm(
        "Deze route verwijderen? Nieuwe leads van dit formulier worden dan niet meer opgeslagen.",
      )
    )
      return;
    const { error } = await supabase.from("meta_lead_routes").delete().eq("id", id);
    if (error) setMessage("Verwijderen mislukt.");
    await load();
  }

  const destination = (r: { target: string | null; site_slug: string | null }) =>
    r.target === "CLIENT"
      ? sites.find((s) => s.slug === r.site_slug)?.name || r.site_slug
      : r.target === "VEDANTIX"
        ? "Vedantix-pipeline"
        : "—";

  return (
    <section className="rounded-2xl border border-slate-200 bg-white p-5">
      <h2 className="flex items-center gap-2 font-semibold">
        <Megaphone size={16} /> Meta Lead Ads en WhatsApp
      </h2>
      <p className="text-sm text-slate-500">
        Koppel een Facebook-pagina (en eventueel één formulier) aan de Vedantix-pipeline of aan een
        klant. Webhook-URL voor Meta: <code className="break-all text-xs">{WEBHOOK}</code>
      </p>

      <form className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-6" onSubmit={add}>
        <input
          className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
          placeholder="Pagina-ID"
          inputMode="numeric"
          value={form.page_id}
          onChange={(e) => setForm({ ...form, page_id: e.target.value })}
        />
        <input
          className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
          placeholder="Formulier-ID (optioneel)"
          inputMode="numeric"
          value={form.form_id}
          onChange={(e) => setForm({ ...form, form_id: e.target.value })}
        />
        <select
          className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
          value={form.target}
          onChange={(e) => setForm({ ...form, target: e.target.value })}
        >
          <option value="VEDANTIX">Vedantix-pipeline</option>
          {sites.map((s) => (
            <option key={s.slug} value={s.slug}>
              Klant: {s.name}
            </option>
          ))}
        </select>
        <input
          className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
          placeholder="Label"
          maxLength={120}
          value={form.label}
          onChange={(e) => setForm({ ...form, label: e.target.value })}
        />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.whatsapp}
            onChange={(e) => setForm({ ...form, whatsapp: e.target.checked })}
          />{" "}
          WhatsApp-opvolging
        </label>
        <button
          type="submit"
          className="rounded-lg bg-slate-950 px-3 py-2 text-sm font-semibold text-white"
        >
          Route toevoegen
        </button>
      </form>

      <ul className="mt-4 divide-y divide-slate-100">
        {routes.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm">
            <div>
              <strong>{r.label}</strong> · pagina {r.page_id}
              {r.form_id ? ` · formulier ${r.form_id}` : " · alle formulieren"} → {destination(r)}
              <span className="block text-xs text-slate-400">
                WhatsApp-opvolging {r.whatsapp_followup ? "aan" : "uit"} ·{" "}
                {r.active ? "actief" : "gepauzeerd"}
              </span>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                className="rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold"
                onClick={() => void update(r.id, { whatsapp_followup: !r.whatsapp_followup })}
              >
                WhatsApp {r.whatsapp_followup ? "uit" : "aan"}
              </button>
              <button
                type="button"
                className="rounded-lg border border-slate-200 px-2 py-1 text-xs font-semibold"
                onClick={() => void update(r.id, { active: !r.active })}
              >
                {r.active ? "Pauzeren" : "Activeren"}
              </button>
              <button
                type="button"
                aria-label="Route verwijderen"
                className="rounded-lg border border-slate-200 px-2 py-1 text-red-600"
                onClick={() => void remove(r.id)}
              >
                <Trash2 size={12} />
              </button>
            </div>
          </li>
        ))}
        {!routes.length && <li className="py-3 text-sm text-slate-400">Nog geen Meta-routes.</li>}
      </ul>

      <h3 className="mt-4 text-sm font-semibold">Laatste Meta-leads</h3>
      <ul className="mt-2 divide-y divide-slate-100 text-sm">
        {events.map((e) => (
          <li key={e.id} className="flex flex-wrap justify-between gap-2 py-2">
            <span>
              {new Date(e.created_at).toLocaleString("nl-NL")} · lead {e.leadgen_id} →{" "}
              {destination(e)}
              {e.error && <span className="block text-xs text-red-600">{e.error}</span>}
            </span>
            <span
              className={
                e.status === "STORED"
                  ? "text-emerald-700"
                  : e.status === "RECEIVED"
                    ? "text-slate-500"
                    : "text-red-600"
              }
            >
              {STATUS_LABEL[e.status]}
              {e.attempts > 1 ? ` (${e.attempts}×)` : ""}
            </span>
          </li>
        ))}
        {!events.length && (
          <li className="py-2 text-slate-400">Nog geen leads via Meta ontvangen.</li>
        )}
      </ul>
      {message && <p className="mt-3 text-sm text-red-600">{message}</p>}
    </section>
  );
}
