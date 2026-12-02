import { getMatchup } from "@/server/matchups";
import { LANDSCAPE, verdictCard } from "@/og/card";

export const runtime = "nodejs";
export const size = LANDSCAPE;
export const contentType = "image/png";
export const alt = "SF Food Fights verdict card";

export default async function Image({ params }: { params: Promise<{ disk: string }> }) {
  const { disk } = await params;
  return verdictCard(await getMatchup(disk), "landscape");
}
