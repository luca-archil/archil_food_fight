import { notFound } from "next/navigation";
import { getMatchup } from "@/server/matchups";
import { MatchupClient } from "@/matchup/MatchupClient";
import { SiteFooter, SiteHeader } from "@/site/SiteHeader";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ disk: string }> };

export async function generateMetadata({ params }: Params) {
  const { disk } = await params;
  const v = await getMatchup(disk).catch(() => null);
  return { title: v ? `${v.a} vs ${v.b} · SF Food Fights` : "SF Food Fights" };
}

export default async function MatchupPage({ params }: Params) {
  const { disk } = await params;
  const view = await getMatchup(disk).catch(() => null);
  if (!view) notFound();
  return (
    <>
      <SiteHeader />
      <MatchupClient initial={view} />
      <SiteFooter />
    </>
  );
}
