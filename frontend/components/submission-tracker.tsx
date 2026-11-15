import { useEffect, useState } from "react";
import { downloadV3, v3 } from "@/lib/learning";

const states = {
  missing: "缺交", pending: "已交待确认", conflict: "已交待选版本", ready: "成绩已确定",
  duplicate: "重复提交", unlisted: "名单外提交",
} as const;
type State = keyof typeof states;
type Roster = { revision: number; codes: string[] };
type Submission = { root_id: string; submission_label: string; batch_name: string | null; state: "pending" | "conflict" | "ready" };
type Tracking = {
  roster: Roster; counts: Record<State, number>; version: string; filtered_total: number;
  items: { code: string; state: State; submissions: Submission[] }[];
};
const pageSize = 30;

export function SubmissionTracker({ assignmentId, enabled, refreshKey, onLocate }: {
  assignmentId: string; enabled: boolean; refreshKey: number; onLocate: (root: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<State | "all">("all");
  const [offset, setOffset] = useState(0);
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<{ key: string; data: Tracking } | null>(null);
  const [draft, setDraft] = useState<{ revision: number; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const path = `assignments/${assignmentId}/submission-tracking`;
  const requestKey = JSON.stringify([path, status, offset, refreshKey, reload]);
  const current = loaded?.data;
  const data = loaded?.key === requestKey ? current : undefined;

  useEffect(() => {
    if (!enabled || !open) return;
    let ignore = false;
    v3<Tracking>(`${path}?status=${status}&limit=${pageSize}&offset=${offset}`).then(result => {
      if (ignore) return;
      if (offset > 0 && offset >= result.filtered_total) {
        setOffset(Math.max(0, Math.floor((result.filtered_total - 1) / pageSize) * pageSize));
      } else {
        setLoaded({ key: requestKey, data: result });
      }
    }).catch(e => { if (!ignore) setError(e.message); });
    return () => { ignore = true; };
  }, [enabled, open, path, status, offset, requestKey]);

  function startEditing(roster: Roster) {
    setError("");
    setNotice("");
    setDraft({ revision: roster.revision, text: roster.codes.join("\n") });
  }

  async function act(work: () => Promise<void>) {
    setBusy(true);
    setError("");
    setNotice("");
    try { await work(); }
    catch (e) { setError(e instanceof Error ? e.message : "请求失败"); }
    finally { setBusy(false); }
  }

  function saveRoster() {
    if (!draft) return;
    void act(async () => {
      const result = await v3<Roster>(`${path}/roster`, "PUT", { expected_revision: draft.revision, text: draft.text });
      setDraft(null);
      setOffset(0);
      setStatus("all");
      setReload(value => value + 1);
      setNotice(result.codes.length ? `已保存 ${result.codes.length} 个应交编号。` : "已清空应交名单。");
    });
  }

  return <section className="v2-dimension" aria-label="提交核对与缺交名单">
    <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
      <summary>提交核对与缺交名单</summary>
      {open && <>
        <div className="v2-actions">
          <button type="button" disabled={busy || !data || !!draft} onClick={() => data && startEditing(data.roster)}>
            {current?.roster.codes.length ? "编辑应交名单" : "录入应交名单"}
          </button>
          <button type="button" disabled={busy} onClick={() => { setError(""); setNotice(""); setReload(value => value + 1); }}>刷新核对结果</button>
          <button type="button" disabled={busy || !data?.roster.codes.length} onClick={() => data && void act(async () => {
            await downloadV3(`${path}/export-csv?version=${data.version}`, `submission-tracking-${assignmentId}.csv`);
            setNotice("已下载整份作业的核对清单。");
          })}>下载核对 CSV</button>
        </div>
        {error && <p role="alert" className="v2-error">{error}</p>}
        {notice && <p role="status">{notice}</p>}
        {draft && <form onSubmit={event => { event.preventDefault(); saveRoster(); }}>
          <label>应交匿名号（一行一个）<textarea rows={6} maxLength={100000} disabled={busy} value={draft.text}
            aria-describedby="submission-roster-help" onChange={event => setDraft({ ...draft, text: event.target.value })} /></label>
          <p id="submission-roster-help">可粘贴表格中的一列编号。单份提交用同一编号，批次文件可命名为「编号.txt」或「编号.md」。</p>
          {data && draft.revision !== data.roster.revision && <p className="v2-error">名单已更新。请复制当前草稿，载入最新版后再核对。</p>}
          <div className="v2-actions">
            <button className="v2-primary" type="submit" disabled={busy || !data || draft.revision !== data.roster.revision}>
              {draft.text.trim() ? "保存应交名单" : "清空应交名单"}
            </button>
            <button type="button" disabled={busy} onClick={() => { setDraft(null); setError(""); }}>取消编辑</button>
            {data && draft.revision !== data.roster.revision && <button type="button" onClick={() => startEditing(data.roster)}>载入最新版名单</button>}
          </div>
        </form>}
        {!data && !error && <p role="status">正在读取提交核对结果…</p>}
        {current && (current.roster.codes.length === 0 ? (!draft && <p>录入应交名单后可查看缺交和重复提交。</p>) : <>
          <p>应交 {current.roster.codes.length} 人 · 已交 {current.roster.codes.length - current.counts.missing} 人 · 缺交 {current.counts.missing} 人 · 重复提交 {current.counts.duplicate} 人 · 名单外 {current.counts.unlisted} 份</p>
          <label>核对状态筛选<select value={status} disabled={busy} onChange={event => {
            setError(""); setOffset(0); setStatus(event.target.value as typeof status);
          }}>
            <option value="all">全部</option>
            {(Object.entries(states) as [State, string][]).map(([key, label]) => <option key={key} value={key}>{label}（{current.counts[key]}）</option>)}
          </select></label>
          {data && (data.items.length ? <div className="v2-table-wrap"><table>
            <thead><tr><th scope="col">匿名号 / 提交标识</th><th scope="col">核对状态</th><th scope="col">原提交</th></tr></thead>
            <tbody>{data.items.map(row => <tr key={row.state === "unlisted" ? row.submissions[0].root_id : `code:${row.code}`}>
              <td>{row.code}</td><td>{states[row.state]}{row.state === "duplicate" && ` · ${row.submissions.length} 份`}</td>
              <td>{row.submissions.length ? row.submissions.map(entry => <p key={entry.root_id}>
                {row.state === "duplicate" && `${entry.submission_label} · `}{entry.batch_name || "单份"} · {entry.root_id.slice(0, 8)}
                {(row.state === "duplicate" || row.state === "unlisted") && ` · ${states[entry.state]}`} {" "}
                <button type="button" onClick={() => onLocate(entry.root_id)}>在总账查看</button>
              </p>) : "—"}</td>
            </tr>)}</tbody>
          </table></div> : <p>当前状态没有记录。</p>)}
          {data && data.filtered_total > pageSize && <div className="v2-actions" aria-label="核对结果分页">
            <button type="button" disabled={busy || offset === 0} onClick={() => setOffset(offset - pageSize)}>上一页</button>
            <span>{offset + 1}–{Math.min(offset + pageSize, data.filtered_total)} / {data.filtered_total}</span>
            <button type="button" disabled={busy || offset + pageSize >= data.filtered_total} onClick={() => setOffset(offset + pageSize)}>下一页</button>
          </div>}
        </>)}
      </>}
    </details>
  </section>;
}
