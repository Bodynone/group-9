import type { Metadata } from "next";
import { ClassroomWorkspace } from "./workspace";
import "./classroom.css";

export const metadata: Metadata = { title: "课程学情 · 阅见", description: "软件工程课程的学习、测验与学情诊断" };

export default function ClassroomPage() {
  return <ClassroomWorkspace />;
}
