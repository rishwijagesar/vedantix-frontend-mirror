import NavBar from "../components/NavBar";
import SEO from "../components/SEO";
import { createBreadcrumbSchema, createFAQSchema, createServiceSchema } from "../utils/schema";
import { SERVICES } from "../data/services";
import { CONTACT } from "../constants/contact";
import "../styles/services.css";
export default function ServiceDetail({ slug }) {
  const service = SERVICES.find(item => item.slug === slug);
  const canonical = `https://vedantix.nl/${slug}`;
  const schemas = [createServiceSchema({ name: service.name, slug, description: service.description, audienceType: "Ondernemers en mkb in Nederland", serviceType: service.name }), createFAQSchema(service.faqs), createBreadcrumbSchema([{name:"Home",url:"https://vedantix.nl/"},{name:"Diensten",url:"https://vedantix.nl/diensten"},{name:service.name,url:canonical}])];
  const whatsapp = `${CONTACT.WHATSAPP_URL}?text=${encodeURIComponent(`Hallo Vedantix, ik wil graag praten over ${service.name.toLowerCase()}.`)}`;
  return <><SEO title={service.title} description={service.description} canonical={canonical} schemas={schemas} /><NavBar /><main className="services-page">
    <section className="services-intro"><div className="services-wrap"><a className="services-back" href="/diensten">← Alle diensten</a><span className="services-kicker">{service.name}</span><h1>{service.headline}</h1><p>{service.intro}</p><a className="services-button" href="/contact#contact-form">Plan een bedrijfsscan →</a><a className="services-text-link" href="#investering">Hoe werkt de prijs?</a></div></section>
    <section className="services-section"><div className="services-wrap"><span className="services-kicker">Mogelijke toepassingen</span><h2>Zo kan het jouw bedrijf helpen.</h2><div className="service-steps">{service.useCases.map((text,index)=><article key={text}><b>0{index+1}</b><p>{text}</p></article>)}</div></div></section>
    <section className="services-section services-tint"><div className="services-wrap service-two-column"><div><span className="services-kicker">Van idee naar oplevering</span><h2>Dit spreken we samen af.</h2><p>Je hebt direct contact met Vedantix. We bepalen het werkproces en de scope, ontwikkelen met AI als hulpmiddel en controleren en testen professioneel. Jij accepteert voor livegang. Gebruik, beheer, support, gegevensverwerking en export worden vooraf afgesproken.</p></div><ul className="service-deliverables">{service.deliverables.map(text=><li key={text}>{text}</li>)}</ul></div></section>
    <section className="services-section" id="investering"><div className="services-wrap"><span className="services-kicker">Investering</span><h2>Een voorstel op maat.</h2><p>Elk bedrijf en elk project is anders. Daarom werken we niet met standaardprijzen. Na een kort gesprek krijg je een helder voorstel met een vaste prijs, exclusief btw, afgestemd op wat jij nodig hebt.</p><a className="services-button" href="/contact#contact-form">Vraag een voorstel aan →</a><p className="service-scope">{service.scope}</p><p>Maatwerk start na een overeengekomen offerte. Bestaande afspraken behouden hun afgesproken tarief.</p></div></section>
    <section className="services-section services-tint"><div className="services-wrap"><h2>Veelgestelde vragen over {service.name.toLowerCase()}</h2><div className="service-faqs">{service.faqs.map(faq=><details key={faq.question}><summary>{faq.question}</summary><p>{faq.answer}</p></details>)}</div></div></section>
    <section className="services-section"><div className="services-wrap services-callout"><h2>Waar wil jij mee beginnen?</h2><p>Vertel ons je doel. We bespreken wat haalbaar is, welke informatie nodig is en hoe we de eerste stap afbakenen.</p><a className="services-button" href="/contact#contact-form">Plan een bedrijfsscan →</a><p><a href="/software-op-maat">Software op maat</a> · <a href="/ai-vindbaarheid">SEO en AI-vindbaarheid</a> · <a href="/diensten">Andere diensten</a></p></div></section>
  </main></>;
}
