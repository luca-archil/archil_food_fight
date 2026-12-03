/**
 * "Is this a restaurant in San Francisco?" — checked before a fight is created, so a fight never starts (or costs
 * anything) for a place outside the city. One Claude call with web search and a structured answer per name.
 * City and County of San Francisco only: Oakland, Daly City, South San Francisco etc. don't count.
 */
import Anthropic from "@anthropic-ai/sdk";

export type PlaceStatus = "in_sf" | "outside_sf" | "closed" | "not_found";
export type PlaceCheck = {
  query: string;
  status: PlaceStatus;
  name: string | null;
  address: string | null;
  neighborhood: string | null;
  source_url: string | null;
  note: string;
};

const MODEL = "claude-opus-5-5";
const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };
const SCHEMA = {
  type: "object",
  properties: {
    places: {
      type: "array",
      items: {
        type: "object",
        properties: {
          query: { type: "string", description: "the name exactly as given" },
          status: { type: "string", enum: ["in_sf", "outside_sf", "closed", "not_found"] },
          name: { ...nullableString, description: "the restaurant's own name, as on its site or listing" },
          address: { ...nullableString, description: "street address of the San Francisco location, if any" },
          neighborhood: { ...nullableString, description: "San Francisco neighborhood, e.g. Mission, Richmond" },
          source_url: { ...nullableString, description: "page that confirms it" },
          note: { type: "string", description: "one short sentence: what you found" },
        },
        required: ["query", "status", "name", "address", "neighborhood", "source_url", "note"],
        additionalProperties: false,
      },
    },
  },
  required: ["places"],
  additionalProperties: false,
};

const SYSTEM = `You check restaurant names for a site where AI agents compare two San Francisco restaurants.
For each name, search the web for the restaurant the person most likely means, then pick one status:
- "in_sf": a restaurant (or bakery, café, bar with food…) currently operating inside the City and County of San Francisco. A chain or a place with several locations counts if at least one is in the city.
- "outside_sf": it exists, but none of its locations are in the city of San Francisco (Oakland, Berkeley, Daly City, South San Francisco, Marin, the Peninsula and everywhere else are outside).
- "closed": it was in San Francisco but has permanently closed.
- "not_found": you can't find a food business by that name.
Always run a web search for every name before answering, even ones you think you know: places move and close.
Prefer the restaurant's own site, then recent listings, and put the page you relied on in source_url.
Don't guess: if the evidence is thin, say so in the note.`;

/** Checks every name in one call. Throws on API errors (the caller decides whether to fail open). */
export async function checkSfRestaurants(names: string[]): Promise<PlaceCheck[]> {
  const client = new Anthropic();
  const messages: Anthropic.Beta.BetaMessageParam[] = [
    { role: "user", content: `Check these names:\n${names.map((n) => `- ${n}`).join("\n")}` },
  ];
  for (let turn = 0; turn < 4; turn++) {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      system: SYSTEM,
      output_config: { effort: "medium", format: { type: "json_schema", schema: SCHEMA } },
      tools: [{ type: "web_search_20260209", name: "web_search", max_uses: 2 * names.length + 2, user_location: { type: "approximate", city: "San Francisco", region: "California", country: "US" } }],
      messages,
    });
    if (res.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: res.content });
      continue;
    }
    if (res.stop_reason === "refusal") throw new Error("the place check was declined");
    const searches = res.usage.server_tool_use?.web_search_requests ?? 0;
    console.log(`[sf-check] ${names.join(" / ")}: ${res.usage.input_tokens} in, ${res.usage.output_tokens} out, ${searches} searches`);
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    const places = (JSON.parse(text) as { places: PlaceCheck[] }).places;
    // Match answers back to the names asked (in order; the model echoes them as `query`).
    return names.map((n, i) => places.find((p) => p.query.trim().toLowerCase() === n.trim().toLowerCase()) ?? places[i] ?? { query: n, status: "not_found", name: null, address: null, neighborhood: null, source_url: null, note: "no answer" });
  }
  throw new Error("the place check didn't finish");
}

/** A visitor-facing reason this name can't fight, or null if it's good to go. */
export function sfProblem(p: PlaceCheck): string | null {
  const who = p.name ?? p.query;
  if (p.status === "in_sf") return null;
  if (p.status === "outside_sf") return `${who} doesn't look like it's in San Francisco${p.address ? ` (${p.address})` : ""}. Fights are for places in the city.`;
  if (p.status === "closed") return `${who} looks permanently closed.`;
  return `We couldn't find a San Francisco restaurant called “${p.query}”. Check the spelling?`;
}
