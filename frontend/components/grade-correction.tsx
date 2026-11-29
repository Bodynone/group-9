import { useEffect, useState } from "react";
import type { Review, TaskV2 } from "@/lib/grading-v2";
import { v3 } from "@/lib/learning";

type Context = {
  record_id: string;
  original_record_id: string;
  review: { total: string; dimensions: Review[] };
  can_correct: boolean;
  history: { record_id: string; supersedes_record_id: string; total: string; reason: string; created_at: string }[];
};

export function GradeCorrection({ task, onSaved, onDirty }: { task: TaskV2; onSaved: () => Promise<void>; onDirty: (value: boolean) => void }) {
  const path = `tasks/${task.id}/correction`;
  const [open, setOpen] = useState(false);
  const [context, setContext] = useState<Context>();
  const [rows, setRows] = useState<Review[] | null>(null);
  const [baseRecord, setBaseRecord] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    if (!open) return;
    let ignore = false;
    v3<Context>(path).then(value => { if (!ignore) setContext(value); }).catch(e => { if (!ignore) setError(e.message); });
    return () => { ignore = true; };
  }, [open, path]);
  const editing = rows !== null;
  useEffect(() => { onDirty(editing); return () => onDirty(false); }, [editing, onDirty]);

  async function save() {
    if (!baseRecord || !rows) return;
    setBusy(true);
    setError("");
    try {
      const result = await v3<Context>(path, "POST", {
        expected_record_id: baseRecord, input_version: task.input_version, rubric_hash: task.rubric_hash,
        context_hash: task.context_hash, correction_reason: reason,
        dimensions: rows.map(({ dimension_id, level_id, reason, reviewed }) => ({ dimension_id, level_id, reason, reviewed })),
      });
      setContext(result);
      setRows(null);
      setBaseRecord(null);
      setReason("");
      setNotice(`已追加更正记录，生效成绩 ${result.review.total} 分。`);
      await onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : "更正未完成");
    } finally {
      setBusy(false);
    }
  }

  return <details onToggle={event => setOpen(event.currentTarget.open)} className="v2-dimension">
    <summary>成绩更正与记录历史</summary>
    {error && <p role="alert" className="v2-error">{error}</p>}
    {notice && <p role="status">{notice}</p>}
    {context && <>
      <p>本稿最新确认成绩 {context.review.total} 分</p>
      {!context.can_correct && <p>请从成绩总账采用本稿后再更正。</p>}
      <a href={`/api/v3/records/${context.original_record_id}/export`} download>下载首次确认 JSON</a>
      {context.history.map(item => <p key={item.record_id}>
        <time dateTime={item.created_at}>{new Date(item.created_at).toLocaleString("zh-CN")}</time> · {item.total} 分 · {item.reason}{" "}
        <a href={`/api/v3/records/${item.record_id}/export`} download>下载此更正版本</a>
      </p>)}
      {context.can_correct && !rows && <div className="v2-actions"><button type="button" disabled={busy} onClick={() => {
        setRows(context.review.dimensions); setBaseRecord(context.record_id); setNotice(""); setError("");
      }}>发起成绩更正</button></div>}
      {rows && <form onSubmit={event => { event.preventDefault(); void save(); }}>
        <fieldset disabled={busy}>
          {rows.map((row, index) => {
            const dimension = task.rubric_snapshot.dimensions.find(item => item.id === row.dimension_id);
            return <fieldset key={row.dimension_id} className="v2-review-row">
              <legend>{dimension?.name}</legend>
              <label>更正后档位<select value={row.level_id ?? ""} required onChange={event => setRows(rows.map((item, i) => i === index ? { ...item, level_id: event.target.value } : item))}>
                {task.rubric_snapshot.levels.map(level => <option key={level.id} value={level.id}>{level.label}（{level.percent}%）</option>)}
              </select></label>
              <label>更正后评语<textarea rows={2} value={row.reason} maxLength={10000} required onChange={event => setRows(rows.map((item, i) => i === index ? { ...item, reason: event.target.value } : item))} /></label>
            </fieldset>;
          })}
          <label>更正原因（内部留档）<textarea rows={2} value={reason} maxLength={1000} required onChange={event => setReason(event.target.value)} /></label>
          <div className="v2-actions"><button type="submit" className="v2-primary" disabled={!reason.trim()}>确认更正并重算</button>
            <button type="button" onClick={() => { setRows(null); setBaseRecord(null); setReason(""); setError(""); }}>取消更正</button></div>
        </fieldset>
      </form>}
    </>}
  </details>;
}
