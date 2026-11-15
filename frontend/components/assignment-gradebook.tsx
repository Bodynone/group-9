"use client";

import { useEffect, useState } from "react";
import { v3 } from "@/lib/learning";

type State = "ready" | "pending" | "conflict";
type Head = { task_id: string; revision: number; status: string; created_at: string };
type Confirmed = Head & { record_id: string; total: string; confirmed_at: string };
type Row = {
  root_id: string; submission_label: string; source: "single" | "batch"; batch_name: string | null;
  state: State; selected: Confirmed | null; candidates: Confirmed[]; heads: Head[];
  selection_version: string; choice: { reason: string; chosen_at: string } | null;
};
type Gradebook = { items: Row[]; total: number; filtered_total: number; counts: Record<State, number>; version: string };
const statusText: Record<State, string> = { ready: "已确定", pending: "待确认", conflict: "待选版本" };
const taskText: Record<string, string> = { queued: "排队中", running: "处理中", pending_review: "待复核", failed: "失败", confirmed: "已确认" };
const pageSize = 30;

export function AssignmentGradebook({ assignmentId, onOpen }: { assignmentId: string; onOpen: (id: string) => Promise<void> }) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<State | "all">("all");
  const [offset, setOffset] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data: Gradebook } | null>(null);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const path = `assignments/${assignmentId}/gradebook`;
  const requestKey = `${path}:${filter}:${offset}:${reload}`;
  const data = loaded?.key === requestKey ? loaded.data : undefined;
  useEffect(() => {
    if (!open) return;
    let ignore = false;
    v3<Gradebook>(`${path}?status=${filter}&limit=${pageSize}&offset=${offset}`).then(value => {
      if (ignore) return;
      if (offset > 0 && offset >= value.filtered_total) {
        setOffset(Math.max(0, Math.floor((value.filtered_total - 1) / pageSize) * pageSize));
      } else setLoaded({ key: requestKey, data: value });
    }).catch(e => { if (!ignore) setError(e.message); });
    return () => { ignore = true; };
  }, [open, path, filter, offset, requestKey]);

  async function act(work: () => Promise<void>) {
    setPending(true); setError(""); setNotice("");
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "请求失败"); }
    finally { setPending(false); }
  }

  async function download(version: string) {
    const response = await fetch(`/api/v3/${path}/export-csv?version=${encodeURIComponent(version)}`, { cache: "no-store" });
    if (!response.ok) {
      const body = await response.json().catch(() => null);
      throw new Error(body?.error?.message || `下载失败（${response.status}）`);
    }
    const url = URL.createObjectURL(await response.blob());
    const anchor = document.createElement("a");
    anchor.href = url; anchor.download = `assignment-gradebook-${assignmentId}.csv`;
    document.body.append(anchor); anchor.click(); anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice(`已导出 ${response.headers.get("X-Exported-Count")} 条成绩，排除 ${response.headers.get("X-Excluded-Count")} 条。`);
  }

  return <section className="v2-card" aria-label="作业成绩总账">
    <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>作业成绩总账</summary>
      <p>汇总本作业的批次和单份。重试与修改稿归在原提交下；成绩以已确认记录为准。</p>
      <div className="v2-actions">
        <button type="button" disabled={pending} onClick={() => { setError(""); setNotice(""); setReload(n => n + 1); }}>刷新总账</button>
        <button type="button" className="v2-primary" disabled={pending || !data?.counts.ready} onClick={() => data && void act(() => download(data.version))}>下载本作业成绩 CSV</button>
      </div>
      {error && <p role="alert" className="v2-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {data && <><p>共 {data.total} 条 · 已确定 {data.counts.ready} · 待确认 {data.counts.pending} · 待选版本 {data.counts.conflict}。下载覆盖整次作业，排除未确定的 {data.total - data.counts.ready} 条。</p>
        <label>总账状态筛选<select value={filter} disabled={pending} onChange={e => { setError(""); setFilter(e.target.value as typeof filter); setOffset(0); }}>
          <option value="all">全部</option><option value="ready">已确定</option><option value="pending">待确认</option><option value="conflict">待选版本</option>
        </select></label>
        {!data.items.length ? <p>当前范围内没有提交。</p> : <div className="v2-table-wrap"><table>
          <thead><tr><th scope="col">匿名号 / 来源</th><th scope="col">成绩状态</th><th scope="col">采用结果</th><th scope="col">查看与处理</th></tr></thead>
          <tbody>{data.items.map(row => <tr key={row.root_id}>
            <td>{row.submission_label}<br /><small>{row.source === "batch" ? row.batch_name || "批次" : "单份"} · 编号 {row.root_id.slice(0, 8)}</small></td>
            <td>{statusText[row.state]}{row.selected && row.heads.some(h => h.status !== "confirmed") && <p>另有未确认或失败稿</p>}</td>
            <td>{row.selected ? `第 ${row.selected.revision} 稿 · ${row.selected.total} 分` : "—"}
              {row.choice && <p>人工选择：{row.choice.reason} <time dateTime={row.choice.chosen_at}>{new Date(row.choice.chosen_at).toLocaleString("zh-CN", { hour12: false })}</time></p>}
            </td>
            <td>{row.selected && <button type="button" disabled={pending} onClick={() => void onOpen(row.selected!.task_id)}>打开采用稿</button>}
              <details><summary>查看当前稿件{row.candidates.length > 1 ? "并选择成绩" : ""}</summary>
                {row.heads.filter(head => head.status !== "confirmed").map(head => <p key={head.task_id}>第 {head.revision} 稿 · {taskText[head.status]} · {head.task_id.slice(0, 8)} <button type="button" disabled={pending} onClick={() => void onOpen(head.task_id)}>打开复核</button></p>)}
                {row.candidates.map(candidate => <p key={candidate.record_id}>第 {candidate.revision} 稿 · 已确认 {candidate.total} 分 · {candidate.task_id.slice(0, 8)} <button type="button" disabled={pending} onClick={() => void onOpen(candidate.task_id)}>查看确认记录</button></p>)}
                {row.candidates.length > 1 && <form key={row.selection_version} onSubmit={event => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  const reason = String(fields.get("reason") || "").trim();
                  if (!reason) { setError("请填写选择理由"); return; }
                  void act(async () => {
                    await v3(`${path}/${row.root_id}/selection`, "POST", { task_id: fields.get("task"), version: row.selection_version, reason });
                    setNotice("已记录采用结果。原确认记录仍可查看。"); setReload(n => n + 1);
                  });
                }}>
                  <label>采用的确认稿<select name="task" required defaultValue="" disabled={pending}><option value="">请选择已确认结果</option>
                    {row.candidates.map(c => <option key={c.task_id} value={c.task_id}>第 {c.revision} 稿 · {c.total} 分 · {c.task_id.slice(0, 8)}</option>)}
                  </select></label>
                  <label>选择理由<textarea name="reason" required maxLength={1000} rows={2} disabled={pending} /></label>
                  <button disabled={pending}>保存采用结果</button>
                </form>}
              </details>
            </td>
          </tr>)}</tbody>
        </table></div>}
        {data.filtered_total > pageSize && <div className="v2-actions"><button type="button" disabled={pending || offset === 0} onClick={() => setOffset(n => n - pageSize)}>上一页</button><button type="button" disabled={pending || offset + pageSize >= data.filtered_total} onClick={() => setOffset(n => n + pageSize)}>下一页</button></div>}
      </>}
      {!data && open && !error && <p role="status">正在读取成绩总账…</p>}
    </details>
  </section>;
}
