# Meta Lead Ads en WhatsApp-opvolging

Leads uit Meta-leadformulieren (Facebook/Instagram Instant Forms) komen automatisch binnen en krijgen,
met toestemming, binnen enkele seconden een WhatsApp-bericht.

```
Advertentie → Meta-formulier → meta-lead-webhook → route (pagina/formulier)
   ├─ Vedantix-pipeline: contact_enquiries → klant + sales_lead + e-mailmelding (/admin/leads)
   └─ Klant: client_leads (bron META) → klantenportaal /portaal
                     └─ toestemming + WhatsApp aan → sjabloonbericht → whatsapp_messages
WhatsApp-antwoorden en statussen → whatsapp-webhook → whatsapp_messages + notitie bij de lead
```

## Eenmalig in Meta regelen

1. **Business-portfolio** in Meta Business Suite met de Vedantix Facebook-pagina en Instagram.
2. **Leadformulier** (Instant Form) met naam, e-mail, telefoon en een **aangepaste disclaimer met
   selectievakje** voor toestemming voor contact via WhatsApp. Zonder aangevinkt vakje wordt er geen
   WhatsApp-bericht verstuurd. Voor de Vedantix-route is een e-mailadres verplicht.
3. **WhatsApp Business-platform**: een telefoonnummer dat niet in de gewone WhatsApp-app gebruikt wordt,
   bedrijfsverificatie, en een goedgekeurd sjabloon (categorie *Marketing* of *Utility*), bijvoorbeeld
   `lead_opvolging`, taal `nl`:
   > Hoi {{1}}, bedankt voor je aanvraag voor de gratis bedrijfsscan van Vedantix! Wanneer schikt het om
   > even te bellen? Je kunt ook direct hier antwoorden.
4. **Meta-app** (developers.facebook.com), type *Business*, met de producten *Webhooks* en *WhatsApp*:
   - Webhooks → *Page* → veld `leadgen`, callback `https://zxnexwqvoznmirajhgxj.supabase.co/functions/v1/meta-lead-webhook`
   - WhatsApp → Configuratie → callback `https://zxnexwqvoznmirajhgxj.supabase.co/functions/v1/whatsapp-webhook`, veld `messages`
   - Verify token: dezelfde waarde als `META_VERIFY_TOKEN` hieronder.
   - Rechten: `leads_retrieval`, `pages_manage_metadata`, `pages_show_list`, `whatsapp_business_messaging`
     (App Review nodig voordat het live werkt).
   - Abonneer de pagina op de app (Graph API: `POST /{page-id}/subscribed_apps?subscribed_fields=leadgen`).
5. **Systeemgebruiker** in Business-instellingen met een permanent token dat toegang heeft tot de pagina
   en het WhatsApp-account.

## Secrets in Supabase (Edge Functions → Secrets)

| Naam | Waarde |
| --- | --- |
| `META_APP_SECRET` | App secret van de Meta-app (controleert de webhookhandtekening) |
| `META_VERIFY_TOKEN` | Zelfgekozen lange willekeurige tekst |
| `META_GRAPH_TOKEN` | Token van de systeemgebruiker (leads ophalen) |
| `WHATSAPP_TOKEN` | Token met `whatsapp_business_messaging` (mag dezelfde zijn) |
| `WHATSAPP_PHONE_NUMBER_ID` | ID van het WhatsApp-nummer (niet het nummer zelf) |
| `WHATSAPP_TEMPLATE_NAME` | Bijv. `lead_opvolging` |
| `WHATSAPP_TEMPLATE_LANG` | `nl` (standaard) |
| `META_GRAPH_VERSION` | Optioneel, standaard `v21.0`; bijwerken als Meta die versie uitfaseert |

Zonder de drie WhatsApp-secrets worden leads wel opgeslagen, maar wordt er geen bericht verstuurd.

## In het Control Center

**Klanten & verkoop → Klantleads & portaal → Meta Lead Ads en WhatsApp**: voeg een route toe met het
pagina-ID (en optioneel formulier-ID), kies Vedantix-pipeline of een klant, en zet WhatsApp-opvolging aan
of uit. Onder *Laatste Meta-leads* zie je per lead of hij is opgeslagen, geen route had of mislukte.

## Gedrag en beveiliging

- Elke webhook wordt gecontroleerd met de `X-Hub-Signature-256`-handtekening; zonder geldige handtekening gebeurt er niets.
- Elk Meta lead-ID wordt één keer opgeslagen (`meta_lead_events`). Bij een fout antwoordt de webhook met
  500, zodat Meta het later opnieuw probeert; al opgeslagen leads worden dan overgeslagen.
- WhatsApp-statussen gaan alleen vooruit (verstuurd → afgeleverd → gelezen).
- Klanten zien in het portaal alleen WhatsApp-berichten van hun eigen leads.

## Tests

`npm test --prefix tests/client-leads` (PGlite voor de database, nep-Meta voor de webhooks).
