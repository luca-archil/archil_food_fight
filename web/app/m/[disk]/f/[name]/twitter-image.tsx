import { getFork } from "@/server/matchups";
import { LANDSCAPE, verdictCard } from "@/og/card";

export const runtime = "nodejs";
export const size = LANDSCAPE;
export const contentType = "image/png";
export const alt = "SF Food Fights what-if verdict card";

export default async function Image({ params }: { params: Promise<{ disk: string; name: string }> }) {
  const { disk, name } = await params;
  return verdictCard(await getFork(disk, name), "landscape");
}
