import { notFound } from "next/navigation";
import { AiReviewScreen } from "@/components/AiReviewScreen";
import { AssignScreen } from "@/components/AssignScreen";
import { CalendarScreen } from "@/components/CalendarScreen";
import { EstimatePriorityScreen } from "@/components/EstimatePriorityScreen";
import { HabitsScreen } from "@/components/HabitsScreen";
import { HolidaysScreen } from "@/components/HolidaysScreen";
import { InboxScreen } from "@/components/InboxScreen";
import { ProjectsScreen } from "@/components/ProjectsScreen";
import { ReadingScreen } from "@/components/ReadingScreen";
import { StatusListScreen } from "@/components/StatusListScreen";
import { OrganizeEmpty } from "@/components/OrganizeStates";
import { ORGANIZE_SCREENS, isOrganizeScreen } from "@/lib/organize";

export function generateStaticParams() {
  return ORGANIZE_SCREENS.map((s) => ({ screen: s.key }));
}

export default async function OrganizeScreenPage({
  params,
}: PageProps<"/organize/[screen]">) {
  const { screen } = await params;
  if (!isOrganizeScreen(screen)) notFound();
  if (screen === "inbox") return <InboxScreen />;
  if (screen === "aireview") return <AiReviewScreen />;
  if (screen === "estimate") return <EstimatePriorityScreen />;
  if (screen === "assign") return <AssignScreen />;
  if (screen === "projects") return <ProjectsScreen />;
  if (screen === "waiting" || screen === "someday")
    return <StatusListScreen status={screen} />;
  if (screen === "habits") return <HabitsScreen />;
  if (screen === "holidays") return <HolidaysScreen />;
  if (screen === "reading") return <ReadingScreen />;
  if (screen === "day" || screen === "week")
    return <CalendarScreen mode={screen} />;
  const label = ORGANIZE_SCREENS.find((s) => s.key === screen)?.label;
  return (
    <OrganizeEmpty
      title={`${label}は準備中です`}
      text="この画面の中身は順次実装されます。"
    />
  );
}
