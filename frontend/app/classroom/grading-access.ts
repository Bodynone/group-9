import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";

export async function guardGradingWorkspace() {
  await connection();
  if (process.env.CLASSROOM_REQUIRE_LOGIN !== "1") return;
  const session = (await cookies()).get("yuejian_classroom");
  if (!session) redirect("/classroom");
  const backend = (process.env.BACKEND_URL || "http://127.0.0.1:8000").replace(/\/$/, "");
  const response = await fetch(backend + "/api/classroom/me", {
    cache: "no-store",
    headers: { cookie: `yuejian_classroom=${encodeURIComponent(session.value)}` },
  }).catch(() => null);
  if (!response?.ok || (await response.json()).user.role !== "teacher") redirect("/classroom");
}
