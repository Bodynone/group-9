import { Suspense } from "react";
import LegacyWorkspace from "@/components/legacy-workspace";
import { guardGradingWorkspace } from "@/app/classroom/grading-access";

async function Workspace() {
  await guardGradingWorkspace();
  return <LegacyWorkspace />;
}

export default function LegacyPage() {
  return <Suspense fallback={<p>正在打开阅见工作台…</p>}><Workspace /></Suspense>;
}
