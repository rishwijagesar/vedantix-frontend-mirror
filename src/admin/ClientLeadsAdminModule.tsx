import { useCallback, useEffect, useState } from "react";
import { Copy, ExternalLink, KeyRound, Plus } from "lucide-react";
import { supabase } from "@/lib/supabase";
import { listPortalSites, type PortalSite } from "@/portal/portal-data";
import MetaLeadRoutesPanel from "./MetaLeadRoutesPanel";

type IntakeKey = {
  id: string;
  site_slug: string;
  label: string;
  key_hint: string;
  active: boolean;
  created_at: string;
  last_used_at: string | null;
};

const INTAKE_URL = "https://zxnexwqvoznmirajhgxj.supabase.co/functions/v1/client-lead-intake";

function snippet(key: string) {
  return `fetch("${INTAKE_URL}", {
  method: "POST",
  headers: { "content-type": "application/json", "x-vedantix-lead-key": "${key}" },
  body: JSON.stringify({ name, email, phone, interest, message, consent_contact: true }),
});`;
}

export default function ClientLeadsAdminModule() {
  const [sites, setSites] = useState<PortalSite[]>([]);
  const [keys, setKeys] = useState<IntakeKey[]>([]);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [site, setSite] = useState("");
  const [label, setLabel] = useState("Website");
  const [created, setCreated] = useState<{ key: string; site: string } | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setMessage("");
    try {
      const [siteRows, keyRows, leadRows] = await Promise.all([
        listPortalSites(),
        supabase.rpc("list_client_lead_intake_keys", { p_site_slug: null }),
        supabase
          .from("client_leads")
          .select("site_slug")
          .in("stage", ["NEW", "FOLLOW_UP", "REACHED", "APPOINTMENT", "QUOTE_SENT"]),
      ]);
      setSites(siteRows);
      setSite((current) => current || siteRows[0]?.slug || "");
      if (keyRows.error) throw new Error("Intake-sleutels konden niet worden geladen.");
      setKeys((keyRows.data || []) as IntakeKey[]);
      const tally: Record<string, number> = {};
      for (const row of (leadRows.data || []) as { site_slug: string }[])
        tally[row.site_slug] = (tally[row.site_slug] || 0) + 1;
      setCounts(tally);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Laden mislukt.");
    }
  }, []);
  useEffect(() => {
    void load();
  }, [load]);

  async function createKey() {
    if (!site || busy) return;
    if (
      !window.confirm(
        `Nieuwe intake-sleutel maken voor ${sites.find((s) => s.slug === site)?.name || site}?`,
      )
    )
      return;
    setBusy(true);
    setMessage("");
    const { data, error } = await supabase.rpc("create_client_lead_intake_key", {
      p_site_slug: site,
      p_label: label,
    });
    setBusy(false);
    if (error || !data) {
      setMessage("Sleutel kon niet worden aangemaakt.");
      return;
    }
    setCreated({ key: (data as { key: string }).key, site });
    await load();
  }

  async function revoke(id: string) {
    if (
      !window.confirm(
        "Deze sleutel intrekken? Formulieren die hem gebruiken leveren daarna geen leads meer aan.",
      )
    )
      return;
    const { error } = await supabase.rpc("revoke_client_lead_intake_key", { p_id: id });
    if (error) setMessage("Intrekken mislukt.");
    await load();
  }

  return (
    <div className="space-y-5">
      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="font-semibold">Leads per klant</h2>
            <p className="text-sm text-slate-500">
              Klanten zien hun leads in het klantenportaal. Jij ziet daar alle websites.
            </p>
          </div>
          <a
            href="/portaal"
            className="inline-flex items-center gap-2 rounded-xl bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white"
          >
            <ExternalLink size={16} /> Open klantenportaal
          </a>
        </div>
        <ul className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {sites.map((s) => (
            <li key={s.slug} className="rounded-xl border border-slate-100 px-4 py-3">
              <strong className="text-sm">{s.name}</strong>
              <span className="block text-xs text-slate-500">
                {counts[s.slug] || 0} open lead(s)
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-2xl border border-slate-200 bg-white p-5">
        <h2 className="flex items-center gap-2 font-semibold">
          <KeyRound size={16} /> Intake-sleutels
        </h2>
        <p className="text-sm text-slate-500">
          Een sleutel koppelt een formulier (website, later Meta of WhatsApp) aan één klant. De
          volledige sleutel zie je alleen bij het aanmaken.
        </p>
        <div className="mt-4 flex flex-wrap gap-2">
          <select
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
            value={site}
            onChange={(e) => setSite(e.target.value)}
          >
            {sites.map((s) => (
              <option key={s.slug} value={s.slug}>
                {s.name}
              </option>
            ))}
          </select>
          <input
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
            value={label}
            maxLength={80}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Label, bijv. Website"
          />
          <button
            type="button"
            disabled={busy || !site}
            onClick={createKey}
            className="inline-flex items-center gap-2 rounded-lg bg-slate-950 px-3 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            <Plus size={14} /> Sleutel maken
          </button>
        </div>

        {created && (
          <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm">
            <p className="font-semibold text-amber-900">
              Kopieer deze sleutel nu; hij wordt niet opnieuw getoond.
            </p>
            <code className="mt-2 block break-all rounded-lg bg-white p-2 text-xs">
              {created.key}
            </code>
            <p className="mt-3 text-xs font-semibold text-amber-900">
              Voorbeeld voor een websiteformulier:
            </p>
            <pre className="mt-1 overflow-x-auto rounded-lg bg-white p-2 text-xs">
              {snippet(created.key)}
            </pre>
            <div className="mt-2 flex gap-2">
              <button
                type="button"
                className="inline-flex items-center gap-1 rounded-lg border border-amber-300 px-2 py-1 text-xs font-semibold"
                onClick={() => void navigator.clipboard?.writeText(created.key)}
              >
                <Copy size={12} /> Kopieer sleutel
              </button>
              <button
                type="button"
                className="rounded-lg px-2 py-1 text-xs font-semibold text-amber-900"
                onClick={() => setCreated(null)}
              >
                Verbergen
              </button>
            </div>
          </div>
        )}

        <ul className="mt-4 divide-y divide-slate-100">
          {keys.map((k) => (
            <li
              key={k.id}
              className="flex flex-wrap items-center justify-between gap-3 py-3 text-sm"
            >
              <div>
                <strong>{sites.find((s) => s.slug === k.site_slug)?.name || k.site_slug}</strong> ·{" "}
                {k.label} · …{k.key_hint}
                <span className="block text-xs text-slate-400">
                  Aangemaakt {new Date(k.created_at).toLocaleDateString("nl-NL")} · Laatst gebruikt{" "}
                  {k.last_used_at ? new Date(k.last_used_at).toLocaleString("nl-NL") : "nooit"}
                </span>
              </div>
              {k.active ? (
                <button
                  type="button"
                  onClick={() => void revoke(k.id)}
                  className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-red-600"
                >
                  Intrekken
                </button>
              ) : (
                <span className="text-xs text-slate-400">Ingetrokken</span>
              )}
            </li>
          ))}
          {!keys.length && (
            <li className="py-3 text-sm text-slate-400">Nog geen intake-sleutels.</li>
          )}
        </ul>
        {message && <p className="mt-3 text-sm text-red-600">{message}</p>}
      </section>
      <MetaLeadRoutesPanel sites={sites} />
    </div>
  );
}
