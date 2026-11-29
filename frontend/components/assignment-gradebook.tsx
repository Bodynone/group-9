"use client";

import { useEffect, useRef, useState } from "react";
import { downloadV3, v3 } from "@/lib/learning";
import { SubmissionTracker } from "./submission-tracker";

type State = "ready" | "pending" | "conflict" | "voided";
type Head = { task_id: string; revision: number; status: string; created_at: string };
type Confirmed = Head & { record_id: string; total: string; confirmed_at: string };
type Row = {
  root_id: string; submission_label: string; source: "single" | "batch"; batch_name: string | null;
  state: State; selected: Confirmed | null; candidates: Confirmed[]; heads: Head[];
  selection_version: string; choice: { reason: string; chosen_at: string } | null;
  voided_at?: string; void_reason?: string;
};
type Gradebook = { items: Row[]; total: number; filtered_total: number; counts: Record<Exclude<State, "voided">, number>; version: string; voided_total?: number;
  statistics: { count: number; average: string | null; minimum: string | null; maximum: string | null; bands: { label: string; count: number }[] };
};
type Feedback = { filename: string; text: string };
const statusText: Record<State, string> = { ready: "已确定", pending: "待确认", conflict: "待选版本", voided: "已作废" };
const taskText: Record<string, string> = { queued: "排队中", running: "处理中", pending_review: "待复核", failed: "失败", confirmed: "已确认" };
const pageSize = 30;

export function AssignmentGradebook({ assignmentId, retained, onOpen, onUpdated }: {
  assignmentId: string; retained: boolean; onOpen: (id: string) => Promise<void>; onUpdated: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<State | "all">("all");
  const [offset, setOffset] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");
  const [feedback, setFeedback] = useState<{ result: Feedback; root: string; version: string; requestKey: string } | null>(null);
  const previewHeading = useRef<HTMLHeadingElement>(null);
  const previewTrigger = useRef<HTMLButtonElement>(null);
  const searchField = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<{ key: string; data: Gradebook } | null>(null);
  const [reload, setReload] = useState(0);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const path = `assignments/${assignmentId}/gradebook`;
  const requestKey = JSON.stringify([path, filter, offset, search, reload]);
  const data = loaded?.key === requestKey ? loaded.data : undefined;
  const preview = feedback?.requestKey === requestKey && feedback.version === data?.version ? feedback : null;
  useEffect(() => {
    if (!open) return;
    let ignore = false;
    v3<Gradebook>(`${path}?status=${filter}&limit=${pageSize}&offset=${offset}&q=${encodeURIComponent(search)}`).then(value => {
      if (ignore) return;
      if (offset > 0 && offset >= value.filtered_total) {
        setOffset(Math.max(0, Math.floor((value.filtered_total - 1) / pageSize) * pageSize));
      } else setLoaded({ key: requestKey, data: value });
    }).catch(e => { if (!ignore) setError(e.message); });
    return () => { ignore = true; };
  }, [open, path, filter, offset, search, requestKey]);
  useEffect(() => { if (preview) previewHeading.current?.focus(); }, [preview]);

  async function act(work: () => Promise<void>) {
    setPending(true); setError(""); setNotice("");
    try { await work(); } catch (e) { setError(e instanceof Error ? e.message : "请求失败"); }
    finally { setPending(false); }
  }

  async function download(endpoint: string, version: string, filename: string, individual = false) {
    const headers = await downloadV3(`${path}/${endpoint}?version=${encodeURIComponent(version)}${individual ? "&download=true" : ""}`, filename);
    setNotice(individual ? "已下载本份确认反馈。" : `已导出 ${headers.get("X-Exported-Count")} 条，排除 ${headers.get("X-Excluded-Count")} 条。`);
  }

  return <section className="v2-card" aria-label="作业成绩总账">
    <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
      <summary>作业成绩总账</summary>
      <p>汇总本作业的批次和单份。重试与修改稿归在原提交下；成绩以已确认记录为准。</p>
      <div className="v2-actions">
        <button type="button" disabled={pending} onClick={() => { setError(""); setNotice(""); setReload(n => n + 1); }}>刷新总账</button>
        <button type="button" className="v2-primary" disabled={pending || !data?.counts.ready} onClick={() => data && void act(() => download("export-csv", data.version, `assignment-gradebook-${assignmentId}.csv`))}>下载本作业成绩 CSV</button>
        {!retained && <button type="button" disabled={pending || !data?.counts.ready} onClick={() => data && void act(() => download("feedback-zip", data.version, `assignment-feedback-${assignmentId}.zip`))}>下载作业反馈 ZIP</button>}
      </div>
      {error && <p role="alert" className="v2-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!retained && <SubmissionTracker key={assignmentId} assignmentId={assignmentId} enabled={open} refreshKey={reload} onLocate={root => {
        setError(""); setFilter("all"); setOffset(0); setSearchInput(root); setSearch(root);
        searchField.current?.focus();
      }} />}
      <form className="v2-inline" onSubmit={e => { e.preventDefault(); setError(""); setOffset(0); setSearch(searchInput.trim()); }}>
        <label>搜索匿名号、批次或提交编号<input ref={searchField} type="search" value={searchInput} onChange={e => setSearchInput(e.target.value)} maxLength={200} /></label>
        <button type="submit" disabled={pending}>查找提交</button>
        {search && <button type="button" disabled={pending} onClick={() => { setError(""); setSearch(""); setSearchInput(""); setOffset(0); }}>清除搜索</button>}
      </form>
      {data && <><p>共 {data.total} 条 · 已确定 {data.counts.ready} · 待确认 {data.counts.pending} · 待选版本 {data.counts.conflict}。批量下载覆盖整次作业，排除未确定的 {data.total - data.counts.ready} 条。</p>
        <details><summary>成绩概况（仅已确定成绩）</summary>
          {data.statistics.count ? <><p>平均 {data.statistics.average} 分 · 最高 {data.statistics.maximum} 分 · 最低 {data.statistics.minimum} 分</p>
            <ul>{data.statistics.bands.map(band => <li key={band.label}>{band.label} 分：{band.count} 份</li>)}</ul></> : <p>暂无已确定成绩，暂不统计分数。</p>}
        </details>
        <label>总账状态筛选<select value={filter} disabled={pending} onChange={e => { setError(""); setFilter(e.target.value as typeof filter); setOffset(0); }}>
          <option value="all">全部</option><option value="ready">已确定</option><option value="pending">待确认</option><option value="conflict">待选版本</option>
          <option value="voided">已作废（{data.voided_total ?? 0}）</option>
        </select></label>
        {!data.items.length ? <p>当前范围内没有提交。</p> : <div className="v2-table-wrap"><table>
          <thead><tr><th scope="col">匿名号 / 来源</th><th scope="col">成绩状态</th><th scope="col">采用结果</th><th scope="col">查看与处理</th></tr></thead>
          <tbody>{data.items.map(row => <tr key={row.root_id}>
            <td>{row.submission_label}<br /><small>{row.source === "batch" ? row.batch_name || "批次" : "单份"} · 编号 {row.root_id.slice(0, 8)}</small></td>
            <td>{statusText[row.state]}{row.void_reason && <p>{row.void_reason}</p>}{row.selected && row.heads.some(h => h.status !== "confirmed") && <p>另有未确认或失败稿</p>}</td>
            <td>{row.selected ? `第 ${row.selected.revision} 稿 · ${row.selected.total} 分` : "—"}
              {row.choice && <p>人工选择：{row.choice.reason} <time dateTime={row.choice.chosen_at}>{new Date(row.choice.chosen_at).toLocaleString("zh-CN", { hour12: false })}</time></p>}
            </td>
            <td>{row.selected && <div className="v2-actions"><button type="button" disabled={pending} onClick={() => void onOpen(row.selected!.task_id)}>打开采用稿</button>
              {!retained && <button type="button" disabled={pending} onClick={e => {
                previewTrigger.current = e.currentTarget;
                void act(async () => {
                  setFeedback(null);
                  const result = await v3<Feedback>(`${path}/${row.root_id}/feedback?version=${encodeURIComponent(data.version)}`);
                  setFeedback({ result, root: row.root_id, version: data.version, requestKey });
                });
              }}>预览反馈</button>}</div>}
              {!retained && <details><summary>管理原提交</summary>
                <form onSubmit={event => {
                  event.preventDefault();
                  const fields = new FormData(event.currentTarget);
                  const action = String((event.nativeEvent as SubmitEvent).submitter?.getAttribute("value") ?? "relabel");
                  const reason = String(fields.get("reason") ?? "").trim();
                  const label = String(fields.get("label") ?? "").trim();
                  if (action !== "relabel" && !reason) { setError("请填写处理原因。"); return; }
                  if (action === "relabel" && !label) { setError("请填写新的提交标识。"); return; }
                  if (action === "void" && !window.confirm("将这条原提交及其所有稿次从核对与统计中排除？")) return;
                  void act(async () => {
                    if (action === "relabel") {
                      await v3(`tasks/${row.root_id}/submission-label`, "PATCH", { submission_label: label, reason, expected_gradebook_version: data.version });
                    } else {
                      await v3(`${path}/${row.root_id}/${action}`, "POST", { reason, version: data.version });
                    }
                    setReload(value => value + 1);
                    setNotice(action === "relabel" ? "已更新提交标识。" : action === "void" ? "原提交已作废。" : "原提交已恢复。");
                    await onUpdated();
                  });
                }}>
                  <label>提交标识<input name="label" defaultValue={row.submission_label} maxLength={200} /></label>
                  <label>处理原因<textarea name="reason" rows={2} maxLength={1000} /></label>
                  <div className="v2-actions"><button type="submit" disabled={pending} value="relabel">保存提交标识</button>
                    <button type="submit" disabled={pending} value={row.state === "voided" ? "restore" : "void"}>{row.state === "voided" ? "恢复原提交" : "作废原提交"}</button></div>
                </form>
              </details>}
              <details><summary>查看当前稿件{row.candidates.length > 1 ? "并选择成绩" : ""}</summary>
                {row.heads.filter(head => head.status !== "confirmed").map(head => <p key={head.task_id}>第 {head.revision} 稿 · {taskText[head.status]} · {head.task_id.slice(0, 8)} <button type="button" disabled={pending} onClick={() => void onOpen(head.task_id)}>打开复核</button></p>)}
                {row.candidates.map(candidate => <p key={candidate.record_id}>第 {candidate.revision} 稿 · 已确认 {candidate.total} 分 · {candidate.task_id.slice(0, 8)} <button type="button" disabled={pending} onClick={() => void onOpen(candidate.task_id)}>查看确认记录</button></p>)}
                {row.candidates.length > 1 && row.state !== "voided" && !retained && <form key={row.selection_version} onSubmit={event => {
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
        {preview && <section aria-label="学生反馈预览">
          <h3 ref={previewHeading} tabIndex={-1}>学生反馈预览</h3><p>下载前请核对匿名号和评语。系统不会发送此文件。</p>
          <pre className="v2-source" tabIndex={0}>{preview.result.text}</pre>
          <div className="v2-actions"><button type="button" disabled={pending} onClick={() => void act(() => download(`${preview.root}/feedback`, preview.version, preview.result.filename, true))}>下载本份反馈 TXT</button>
            <button type="button" disabled={pending} onClick={() => { setFeedback(null); previewTrigger.current?.focus(); }}>关闭预览</button></div>
        </section>}
      </>}
      {!data && open && !error && <p role="status">正在读取成绩总账…</p>}
    </details>
  </section>;
}
