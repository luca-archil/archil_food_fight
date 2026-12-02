/** Downloadable verdict card: /api/card/<disk>?layout=portrait|landscape[&fork=<name>][&download=1] */
import { getFork, getMatchup } from "@/server/matchups";
import { verdictCard } from "@/og/card";

export const runtime = "nodejs";

export async function GET(req: Request, ctx: { params: Promise<{ disk: string }> }) {
  const { disk } = await ctx.params;
  const q = new URL(req.url).searchParams;
  const fork = q.get("fork");
  const layout = q.get("layout") === "portrait" ? "portrait" : "landscape";
  try {
    const view = fork ? await getFork(disk, fork) : await getMatchup(disk);
    const res = await verdictCard(view, layout);
    if (q.get("download")) {
      const slug = `${view.a}-vs-${view.b}${fork ? "-what-if" : ""}`.toLowerCase().replace(/[^a-z0-9]+/g, "-");
      res.headers.set("content-disposition", `attachment; filename="sff-${slug}-${layout}.png"`);
    }
    return res;
  } catch {
    return new Response("not found", { status: 404 });
  }
}
