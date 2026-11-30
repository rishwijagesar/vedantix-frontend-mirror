import { createFileRoute, redirect } from "@tanstack/react-router";

// De prijzenpagina's zijn bewust offline gehaald: Vedantix werkt met een voorstel op maat per klant.
// Oude links en zoekresultaten sturen we permanent door naar het contactformulier.
export const Route = createFileRoute("/prijzen_/beheer-onderhoud")({
  beforeLoad: () => {
    throw redirect({ to: "/contact", hash: "contact-form", statusCode: 301 });
  },
  component: () => null,
});
