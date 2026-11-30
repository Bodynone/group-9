import Link from "next/link";
import { Suspense } from "react";
import { TeacherWorkspace } from "@/components/teacher-workspace";
import { guardGradingWorkspace } from "@/app/classroom/grading-access";

async function Workspace() {
  await guardGradingWorkspace();
  return <>
    <nav aria-label="阅见入口" style={{ padding: "0.65rem 1rem", background: "#e7f4f1", color: "#154e48" }}>
      <Link href="/classroom" style={{ textDecoration: "underline" }}>进入课程学情（学生与教师）</Link>
    </nav>
    <TeacherWorkspace />
  </>;
}

export function GradingEntry() {
  return <Suspense fallback={<p>正在打开阅见工作台…</p>}><Workspace /></Suspense>;
}
