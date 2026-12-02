import { notFound } from "next/navigation";
import { getFork } from "@/server/matchups";
import { MatchupClient } from "@/matchup/MatchupClient";
import { SiteFooter, SiteHeader } from "@/site/SiteHeader";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ disk: string; name: string }> };

export async function generateMetadata({ params }: Params) {
  const { disk, name } = await params;
  const v = await getFork(disk, name).catch(() => null);
  return { title: v ? `What if… ${v.a} vs ${v.b} · SF Food Fights` : "SF Food Fights" };
}

export default async function ForkPage({ params }: Params) {
  const { disk, name } = await params;
  const view = await getFork(disk, name).catch(() => null);
  if (!view) notFound();
  return (
    <>
      <SiteHeader />
      <MatchupClient initial={view} />
      <SiteFooter />
    </>
  );
}
