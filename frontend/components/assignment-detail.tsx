"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { TaskSettings } from "@/components/task-settings";
import { LearningSettings } from "@/components/learning-settings";
import { LearningReview } from "@/components/learning-review";
import { LearningResults } from "@/components/learning-results";
import { AssignmentGradebook } from "@/components/assignment-gradebook";
import { LearningEvaluation } from "@/components/learning-evaluation";
import { GradeCorrection } from "@/components/grade-correction";
import { v2, versionFields, type AnalyticsV2, type Assignment, type BatchV2, type Course, type Evidence, type Review, type RubricVersion, type SubmissionSummary, type TaskV2 } from "@/lib/grading-v2";
import { allV2 } from "@/lib/workspace-navigation";
import { v3 } from "@/lib/learning";

export type DetailStep = "settings" | "grading" | "results" | "evaluation";
const statusName: Record<string, string> = { queued: "排队中", running: "正在批改", pending_review: "待教师复核", confirmed: "已确认", failed: "失败", completed: "草稿处理结束", partial_failed: "部分失败" };
const possibleContact = (text: string) => /(?<!\d)1[3-9]\d{9}(?!\d)/.test(text)
  || (text.includes("@") && /[\w.+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,24}/i.test(text));

function rememberBatch(id?: string) {
  const url = new URL(window.location.href);
  if (id) url.searchParams.set("batch", id); else url.searchParams.delete("batch");
  window.history.replaceState(null, "", url);
}
function Chart({ data }: { data: AnalyticsV2 }) {
  const dimensions = data.dimensions;
  if (data.analyzed === 0) return <p>当前统计口径下暂无可分析结果。</p>;
  if (dimensions.length <= 2) return <div>{dimensions.map(d => <label key={d.id}>{d.name} · {d.scoring_rate}%<meter min={0} max={100} value={Number(d.scoring_rate)} /></label>)}</div>;
  // Numeric conversion here positions SVG marks from server-computed rates;
  // component grades and averages are never calculated in the browser.
  const point = (i: number, rate: number) => {
    const angle = (Math.PI * 2 * i / dimensions.length) - Math.PI / 2;
    return [180 + Math.cos(angle) * 110 * rate, 160 + Math.sin(angle) * 110 * rate];
  };
  return <svg className="v2-chart" viewBox="0 0 360 330" role="img" aria-label={`${dimensions.length}维平均得分率雷达图`}>
    {[0.25, 0.5, 0.75, 1].map(rate => <polygon key={rate} points={dimensions.map((_, i) => point(i, rate).join(",")).join(" ")} fill="none" stroke="#d7e1d0" />)}
    {dimensions.map((d, i) => { const p = point(i, 1.26); const end = point(i, 1); return <g key={d.id}><line x1={180} y1={160} x2={end[0]} y2={end[1]} stroke="#e3e8ee" /><text x={p[0]} y={p[1]} textAnchor="middle" fontSize={10}>{d.name}</text></g>; })}
    <polygon points={dimensions.map((d, i) => point(i, Number(d.scoring_rate) / 100).join(",")).join(" ")} fill="#8aab6344" stroke="#648740" strokeWidth={2} />
  </svg>;
}


export function AssignmentDetail({ assignment: initialAssignment, versions, courses, initialTaskId, initialBatchId, initialStep, onDirty, onChanged, onRoute }: {
  assignment: Assignment; versions: RubricVersion[]; courses: Course[]; initialTaskId?: string; initialBatchId?: string; initialStep: DetailStep;
  onDirty: (value: boolean) => void; onChanged: () => Promise<void>; onRoute: (step: DetailStep, taskId?: string) => void;
}) {
  const [assignment, setAssignment] = useState(initialAssignment);
  const [step, setStep] = useState<DetailStep>(initialStep);
  const [task, setTask] = useState<TaskV2 | null>(null);
  const [review, setReview] = useState<Review[]>([]);
  const [dirty, setDirty] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [learningSettingsDirty, setLearningSettingsDirty] = useState(false);
  const [learningReviewDirty, setLearningReviewDirty] = useState(false);
  const [evaluationDirty, setEvaluationDirty] = useState(false);
  const [correctionDirty, setCorrectionDirty] = useState(false);
  const [records, setRecords] = useState<SubmissionSummary[]>([]);
  const [showReplaced, setShowReplaced] = useState(false);
  const [batches, setBatches] = useState<Pick<BatchV2, "id" | "name" | "assignment_id">[]>([]);
  const [batch, setBatch] = useState<BatchV2 | null>(null);
  const [analytics, setAnalytics] = useState<AnalyticsV2 | null>(null);
  const [basis, setBasis] = useState("confirmed");
  const [source, setSource] = useState("");
  const [label, setLabel] = useState("匿名提交-01");
  const [files, setFiles] = useState<{ filename: string; submission_label: string; text: string }[]>([]);
  const hasContactInFiles = useMemo(() => files.some(file => possibleContact(file.filename) || possibleContact(file.text)), [files]);
  const [batchName, setBatchName] = useState("本次作业");
  const [highlight, setHighlight] = useState<Evidence | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const mounted = useRef(true);
  const openGeneration = useRef(0);
  const batchGeneration = useRef(0);
  const evidenceMark = useRef<HTMLElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const pendingKeys = useRef(new Map<string, string>());
  const settingsChanged = useCallback((value: boolean) => setSettingsDirty(value), []);
  const learningSettingsChanged = useCallback((value: boolean) => setLearningSettingsDirty(value), []);
  const learningReviewChanged = useCallback((value: boolean) => setLearningReviewDirty(value), []);
  const evaluationChanged = useCallback((value: boolean) => setEvaluationDirty(value), []);
  useEffect(() => { if (highlight) evidenceMark.current?.scrollIntoView({ block: "center", behavior: "smooth" }); }, [highlight]);
  useEffect(() => { onDirty(dirty || settingsDirty || learningSettingsDirty || learningReviewDirty || evaluationDirty || correctionDirty || !!source.trim() || files.length > 0); return () => onDirty(false); }, [dirty, settingsDirty, learningSettingsDirty, learningReviewDirty, evaluationDirty, correctionDirty, source, files, onDirty]);
  const refresh = useCallback(async () => {
    const [rows, list] = await Promise.all([allV2<SubmissionSummary>(`tasks?assignment_id=${assignment.id}`), allV2<Pick<BatchV2,"id"|"name"|"assignment_id">>(`batches?assignment_id=${assignment.id}`)]);
    if (mounted.current) { setRecords(rows); setBatches(list); }
  }, [assignment.id]);
  function go(next: DetailStep) { setStep(next); onRoute(next, task?.id); }
  const loadTask = useCallback((value: TaskV2, activate = true) => {
    if (!mounted.current) return;
    if (value.assignment_snapshot.id !== initialAssignment.id) throw new Error("该提交属于其他作业任务，请从任务列表重新进入。");
    setTask(value); setReview(value.review?.dimensions || []); setDirty(false); setHighlight(null);
    if (activate) { setStep("grading"); onRoute("grading", value.id); }
    try { localStorage.setItem("yuejian.v2-task", value.id); } catch { /* Optional storage. */ }
  }, [initialAssignment.id, onRoute]);
  useEffect(() => {
    mounted.current = true;
    let cancelled = false;
    const timer = setTimeout(() => {
      refresh().catch(e => { if (!cancelled) setError(e.message); });
      if (initialTaskId) v2<TaskV2>(`tasks/${initialTaskId}`).then(value => { if (!cancelled) loadTask(value, false); }).catch(e => { if (!cancelled) setError(e.message); });
      if (initialBatchId) {
        const generation = batchGeneration.current;
        v2<BatchV2>(`batches/${encodeURIComponent(initialBatchId)}`).then(value => {
          if (cancelled || generation !== batchGeneration.current) return;
          if (value.assignment_id !== initialAssignment.id) throw new Error("链接中的批次不属于当前作业任务");
          setBatch(value);
        }).catch(e => { if (!cancelled && generation === batchGeneration.current) { rememberBatch(); setError(e.message); } });
      }
    }, 0);
    return () => { cancelled = true; mounted.current = false; clearTimeout(timer); };
  }, [initialTaskId, initialBatchId, initialAssignment.id, loadTask, refresh]);
  useEffect(() => {
    if (!task || !["queued", "running"].includes(task.status)) return;
    let cancelled = false;
    const generation = openGeneration.current;
    const timer = setInterval(() => v2<TaskV2>(`tasks/${task.id}`).then(value => {
      if (!cancelled && generation === openGeneration.current) { loadTask(value, false); if (!["queued", "running"].includes(value.status)) void refresh(); }
    }).catch(e => { if (!cancelled) setError(e.message); }), 1000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [task, loadTask, refresh]);
  useEffect(() => {
    if (!batch) return;
    let cancelled = false;
    v2<AnalyticsV2>(`batches/${batch.id}/analytics?basis=${basis}`).then(value => { if (!cancelled) setAnalytics(value); }).catch(e => { if (!cancelled) setError(e.message); });
    const timer = ["queued", "running"].includes(batch.status) ? setInterval(() => v2<BatchV2>(`batches/${batch.id}`).then(value => { if (!cancelled) { setBatch(value); void refresh(); } }).catch(e => { if (!cancelled) setError(e.message); }), 1000) : null;
    return () => { cancelled = true; if (timer) clearInterval(timer); };
  }, [batch, basis, refresh]);
  async function act(work: () => Promise<void>) {
    setBusy(true); setError(""); setNotice("");
    try { await work(); return true; } catch (e) { if (mounted.current) setError(e instanceof Error ? e.message : "请求失败"); return false; } finally { if (mounted.current) setBusy(false); }
  }
  async function submitOnce<T>(path: string, body?: unknown, version = "v2"): Promise<T> {
    const signature = version + path + JSON.stringify(body), key = pendingKeys.current.get(signature) || crypto.randomUUID();
    pendingKeys.current.set(signature, key);
    const request = version === "v3" ? v3 : v2;
    const result = await request<T>(path, "POST", body, key); pendingKeys.current.delete(signature); return result;
  }
  async function submitSingle(manual: boolean) {
    if ((dirty || learningReviewDirty || correctionDirty) && !window.confirm("当前评分或修改稿尚未保存。继续切换提交？")) return;
    await act(async () => {
      ++openGeneration.current;
      const body = { assignment_id: assignment.id, submission_label: label, text: source };
      loadTask(await submitOnce<TaskV2>(manual ? "manual-submissions" : "tasks", body, manual ? "v3" : "v2"));
      setSource("");
      if (manual) setNotice("已打开人工批改。请逐项选择档位、填写理由并保存。");
      await refresh();
    });
  }
  async function openRecord(id: string) {
    if ((dirty || learningReviewDirty || correctionDirty) && !window.confirm("当前评分或修改稿尚未保存。继续切换提交？")) return;
    const generation = ++openGeneration.current;
    await act(async () => { const value = await v2<TaskV2>(`tasks/${id}`); if (generation === openGeneration.current) loadTask(value); });
  }
  async function chooseBatch(id: string) {
    const generation = ++batchGeneration.current;
    setAnalytics(null); setBatch(null); rememberBatch();
    if (!id) return;
    await act(async () => { const value = await v2<BatchV2>(`batches/${id}`); if (value.assignment_id !== assignment.id) throw new Error("该批次不属于当前作业任务"); if (mounted.current && generation === batchGeneration.current) { setBatch(value); rememberBatch(value.id); } });
  }
  async function submitBatch(manual: boolean) {
    await act(async () => {
      const value = await submitOnce<BatchV2>(manual ? "manual-batches" : "batches", { assignment_id: assignment.id, name: batchName, files }, manual ? "v3" : "v2");
      ++batchGeneration.current;
      setAnalytics(null); setBatch(value); rememberBatch(value.id); setFiles([]);
      if (fileInput.current) fileInput.current.value = "";
      go("results");
      if (manual) setNotice(`已导入 ${value.total_count} 份作业，可从本批次逐份打开评分。`);
      await refresh();
    });
  }
  async function takeOverFailures() {
    if (!batch || !window.confirm("将此批次当前失败的提交转人工？已确认、待复核和运行中的提交不会变化。")) return;
    await act(async () => {
      const result = await v3<{batch: BatchV2; converted_task_ids: string[]}>(`batches/${batch.id}/manual-failures`, "POST");
      setBatch(result.batch);
      if (task && result.converted_task_ids.includes(task.id)) loadTask(await v2<TaskV2>(`tasks/${task.id}`), false);
      setNotice(`已将 ${result.converted_task_ids.length} 份失败提交转人工。`);
      await refresh();
    });
  }
  async function retryFailures() {
    if (!batch) return;
    await act(async () => {
      const result = await submitOnce<{ batch: BatchV2; task_ids: string[] }>(`batches/${batch.id}/retry-failures`, undefined, "v3");
      setBatch(result.batch);
      await refresh();
      setNotice(result.task_ids.length ? `已重新排队 ${result.task_ids.length} 份失败提交。` : "当前批次没有可重试的失败项。");
    });
  }
  async function addFiles(selected: File[]) {
    if (!selected.length || busy || assignment.closed_at) return;
    await act(async () => {
      const names = new Set(files.map(file => file.filename.toLowerCase()));
      const additions = [];
      let skipped = 0;
      for (const file of selected) {
        const name = file.name.toLowerCase();
        if (names.has(name)) { skipped++; continue; }
        names.add(name);
        additions.push(file);
      }
      if (names.size > 100) throw new Error("每批最多 100 份文本");
      const encoder = new TextEncoder();
      if (files.reduce((sum, file) => sum + encoder.encode(file.text).length, 0) + additions.reduce((sum, file) => sum + file.size, 0) > 5000000) throw new Error("每批正文最多 5 MB");
      const parsed = await Promise.all(additions.map(async file => {
        if (!/\.(txt|md)$/i.test(file.name) || file.size > 200000) throw new Error(`${file.name}：仅支持 200000 字节以内的 TXT/MD`);
        const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(await file.arrayBuffer());
        if (!text.trim() || Array.from(text).length > 50000) throw new Error(`${file.name}：正文须为 1 至 50000 字符`);
        return { filename: file.name, submission_label: file.name, text };
      }));
      setFiles([...files, ...parsed]);
      setNotice(!files.length && !skipped ? `已解析${parsed.length}份文件，保留原始换行和字符。`
        : `已追加 ${parsed.length} 份文件${skipped ? `，跳过 ${skipped} 份同名文件` : ""}。`);
    });
  }
  function editReview(index: number, fields: Partial<Review>) { setReview(review.map((row,i) => i === index ? { ...row, ...fields, reviewed: fields.reviewed ?? false } : row)); setDirty(true); }
  const completeReview = review.every(row => row.level_id && row.reason.trim());
  const batchIndex = batch?.items.findIndex(item => item.task_id === task?.id) ?? -1;
  const nextInBatch = batch && batchIndex >= 0 && [...batch.items.slice(batchIndex + 1), ...batch.items.slice(0, batchIndex)].find(item => item.status === "pending_review" && !item.voided);
  const nextPending = nextInBatch ? nextInBatch.task_id : records.find(item => item.id !== task?.id && item.status === "pending_review" && !item.voided && !item.replaced_by && !item.retained_at)?.id;
  const bound = versions.find(v => v.id === assignment.rubric_version_id);
  const canSubmit = assignment.state === "published" && !assignment.closed_at && !busy;
  const taskReadOnly = task?.status !== "pending_review" || !!task.replaced_by || !!task.submission_voided || !!task.retained_at || busy;
  const text = Array.from(task?.text || "");
  function tabKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const keys: DetailStep[] = ["settings","grading","results","evaluation"];
    const next = event.key === "ArrowRight" ? (index+1)%4 : event.key === "ArrowLeft" ? (index+3)%4 : event.key === "Home" ? 0 : event.key === "End" ? 3 : -1;
    if (next >= 0) { event.preventDefault(); go(keys[next]); document.getElementById(`detail-tab-${keys[next]}`)?.focus(); }
  }
  return <>
    <section className="v2-context" aria-label="当前作业上下文"><div><span>{assignment.closed_at ? "已关闭收取" : assignment.state === "published" ? "已发布任务" : "任务草稿"}</span><h1>{assignment.title}</h1><p>绑定标准：{bound?.definition.title || assignment.rubric_version_id} · v{bound?.version_no ?? "历史版本"}</p></div>
      <p>所有提交、复核记录和统计均限定在这个作业任务内。标准库中查看其他量表不会改变这里的绑定。</p></section>
    <nav className="v2-detail-tabs" role="tablist" aria-label="作业任务流程">{([['settings','任务设置'],['grading','提交与复核'],['results','结果与学情'],['evaluation','教学评测']] as const).map(([key,title],i) => <button key={key} role="tab" id={`detail-tab-${key}`} aria-controls={`detail-${key}`} aria-selected={step===key} tabIndex={step===key?0:-1} disabled={busy} onKeyDown={e => tabKey(e,i)} onClick={() => go(key)}>{title}</button>)}</nav>
    <div role="status" className="v2-notice">{notice}</div>{error && <p role="alert" className="v2-error">{error}</p>}
    <div role="tabpanel" id="detail-settings" aria-labelledby="detail-tab-settings" hidden={step!=="settings"}>
      <TaskSettings key={`${assignment.id}:${assignment.revision}`} assignment={assignment} versions={versions} courses={courses} busy={busy} onDirty={settingsChanged} onSubmit={() => go("grading")}
        onLifecycle={action => act(async () => { const value = await v3<Assignment>(`assignments/${assignment.id}/${action}`, "POST", { expected_revision: assignment.revision }); setAssignment(value); await onChanged(); setNotice(action === "close" ? "已关闭作业收取，可继续复核与更正。" : "作业已重新开放收取。"); })}
        onCopy={form => act(async () => { const copy = await v3<Assignment>(`assignments/${assignment.id}/copy`, "POST", { expected_revision: assignment.revision, course_id: form.get("course_id"), rubric_version_id: form.get("rubric_version_id") }); await onChanged(); setNotice(`已建立任务草稿「${copy.title}」，可从任务列表打开。`); })}
        onRetention={body => act(async () => {
          const value = await v3<Assignment & { checkpoint_complete?: boolean }>(`assignments/${assignment.id}/purge`, "POST", body);
          setAssignment(value); setTask(null); setReview([]); setBatch(null); setAnalytics(null); rememberBatch(); onRoute("settings");
          await refresh(); await onChanged();
          setNotice(value.checkpoint_complete === false ? "清理已保存。请退出其他数据库读取并停止服务，再核对 SQLite 日志。" : "已执行结课清理，请一并处理含原数据的旧备份。");
        })}
        onSave={form => act(async () => { const value = await v2<Assignment>(`assignments/${assignment.id}`,"PATCH",{expected_revision:assignment.revision,title:form.get("title"),instructions:form.get("instructions"),reference_text:form.get("reference_text"),rubric_version_id:form.get("rubric_version_id")}); setAssignment(value); await onChanged(); setNotice("任务修改已保存，可以预览发布。"); })}
        onPublish={() => act(async () => { const value=await v2<Assignment>(`assignments/${assignment.id}/publish`,"POST",{expected_revision:assignment.revision}); setAssignment(value); await onChanged(); setNotice("任务已发布，点击开始提交学生作业。"); })} />
      <LearningSettings assignment={assignment} onDirty={learningSettingsChanged} />
    </div>
    <div role="tabpanel" id="detail-grading" aria-labelledby="detail-tab-grading" hidden={step!=="grading"}>
      {assignment.state!=="published" && <p className="v2-validation">当前任务尚未发布，请先在任务设置中保存并发布。<button onClick={() => go("settings")}>前往任务设置</button></p>}
      {assignment.closed_at && <p className="v2-validation">{assignment.retained_at ? "作业已执行结课清理。" : "作业已停止接收新提交，仍可查看历史和处理已有成绩。"}</p>}
      <div className="v2-detail-grid"><div>
        <section className="v2-card"><h2>提交学生作业文本</h2><p>本次批改任务：{assignment.title}</p>
          <p>粘贴学生作业后，可按绑定标准生成 AI 草稿，也可以直接人工批改。人工批改无需连接模型。</p>
          <label>匿名提交号<input value={label} onChange={e => setLabel(e.target.value)} maxLength={200} /></label>
          <label>作业正文<textarea aria-label="作业正文" rows={9} value={source} onChange={e => setSource(e.target.value)} placeholder="粘贴文本前请去除姓名、学号等身份信息" /></label>
          {(possibleContact(source) || possibleContact(label)) && <p className="v2-validation">检测到疑似手机号或邮箱，提交前请核查并脱敏。</p>}
          <div className="v2-actions"><button className="v2-primary" disabled={!canSubmit || !label.trim() || !source.trim()} onClick={() => void submitSingle(false)}>按当前作业标准生成草稿</button><button disabled={!canSubmit || !label.trim() || !source.trim()} onClick={() => void submitSingle(true)}>直接人工批改</button></div>
          <h3>批量 TXT / MD</h3><p>使用匿名号作为文件名。上传前请检查正文中的姓名、学号、电话和邮箱。</p>
          <label>批次名称<input value={batchName} onChange={e => setBatchName(e.target.value)} /></label>
          <div className="v2-validation" onDragOver={event => event.preventDefault()} onDrop={event => { event.preventDefault(); void addFiles(Array.from(event.dataTransfer.files)); }}>
            <label>选择多个文本文件<input ref={fileInput} type="file" multiple accept=".txt,.md" disabled={busy || !!assignment.closed_at} onChange={event => {
              void addFiles(Array.from(event.currentTarget.files || [])); event.currentTarget.value = "";
            }} /></label><p>也可拖入追加。每批最多 100 份 / 5 MB。</p>
          </div><p>已选 {files.length} 份</p>
          {hasContactInFiles && <p className="v2-validation">所选文件中有疑似手机号或邮箱，请核查后再上传。</p>}
          {files.length > 0 && <details><summary>查看待导入文件</summary><ul>{files.map(file => <li key={file.filename}>{file.filename}{" "}<button type="button" disabled={busy} onClick={() => setFiles(files.filter(item => item !== file))}>移除</button></li>)}</ul></details>}
          <div className="v2-actions"><button disabled={!canSubmit || !files.length || !batchName.trim()} onClick={() => void submitBatch(false)}>创建批量任务</button><button disabled={!canSubmit || !files.length || !batchName.trim()} onClick={() => void submitBatch(true)}>导入为人工批次</button></div>
        </section>

        <section className="v2-card" aria-label="本次作业的提交记录"><h2>本次作业的提交记录</h2><p>单份与批量记录统一保留在此处，刷新后仍可打开。</p>
          <label className="v2-checkbox"><input type="checkbox" checked={showReplaced} onChange={e => setShowReplaced(e.target.checked)} />显示已替换的重试历史</label>
          {records.length ? <div className="v2-table-wrap"><table><thead><tr><th>匿名提交号</th><th>状态</th><th>最近保存总分</th><th>操作</th></tr></thead><tbody>
            {records.filter(r => showReplaced || !r.replaced_by).map(r => <tr key={r.id}><td>{r.submission_label}</td><td>{r.voided ? "已作废" : r.replaced_by ? "已由重试替换" : statusName[r.status]}</td><td>{r.total ?? "—"}</td><td><button disabled={busy} onClick={() => void openRecord(r.id)}>打开复核</button></td></tr>)}
          </tbody></table></div> : <p>暂无提交。可粘贴一份文本，或批量上传TXT / MD。</p>}
        </section>
      </div><div>
        {task && <section className="v2-card" aria-label="动态评分与复核"><div className="v2-section-title"><h2>逐项复核 · {task.submission_label}</h2><span>{task.source === "manual" && task.status === "pending_review" ? "待人工评分" : statusName[task.status]}</span></div>
          <p>{task.assignment_snapshot.title} · {task.rubric_snapshot.dimensions.length} 个维度 · 模型调用 {task.model_calls} 次 · 修正 {task.repair_rounds} 轮</p>
          {task.replaced_by && <p className="v2-validation">该记录已由重试替换，仅供历史查看。<button onClick={() => void openRecord(task.replaced_by!)}>打开最新重试</button></p>}{task.security_detail && <p className="v2-error">{task.security_detail}</p>}
          {task.error && <p className="v2-error">{task.error.code}：{task.error.message}</p>}
          {task.status === "failed" && task.error?.code === "model_http_429" && <p>模型服务当前限流。可以直接转人工继续评分，或等配额恢复后再重试。</p>}
          {task.submission_voided && <p>此原提交已作废，可在成绩总账恢复。</p>}
          {task.status === "failed" && !task.submission_voided && !task.retained_at && <div className="v2-actions"><button disabled={busy || !!task.replaced_by} onClick={() => void act(async () => { loadTask(await submitOnce<TaskV2>(`tasks/${task.id}/retry`)); if (batch) setBatch(await v2<BatchV2>(`batches/${batch.id}`)); })}>重试本份</button><button disabled={busy || !!task.replaced_by} onClick={() => void act(async () => loadTask(await v2<TaskV2>(`tasks/${task.id}/manual`, "POST")))}>转人工批改</button></div>}
          <details><summary>冻结标准与任务要求</summary><p>{task.assignment_snapshot.instructions}</p><p>参考说明：{task.assignment_snapshot.reference_text || "未提供"}</p><p>量表版本：{task.rubric_version_id}</p><p className="v2-hash">原文 SHA-256：{task.input_version}<br />量表 SHA-256：{task.rubric_hash}<br />上下文 SHA-256：{task.context_hash}</p></details>
          <details key={task.id} open={!!highlight || task.source === "manual"}><summary>学生原文{highlight ? ` · 已定位第${highlight.paragraph}段` : ""}</summary><div className="v2-source" tabIndex={0}>{highlight ? <>{text.slice(0, highlight.start).join("")}<mark ref={evidenceMark}>{text.slice(highlight.start, highlight.end).join("")}</mark>{text.slice(highlight.end).join("")}</> : task.text}</div></details>
          {review.map((row, index) => {
            const dimension = task.rubric_snapshot.dimensions.find(d => d.id === row.dimension_id);
            const draft = task.draft?.dimensions.find(d => d.dimension_id === row.dimension_id);
            return <fieldset className="v2-review-row" key={row.dimension_id} disabled={busy}>
              <legend>{dimension?.name} · 满分 {dimension?.max_score}</legend>
              <label>评分档位<select disabled={taskReadOnly} value={row.level_id || ""} onChange={e => editReview(index, { level_id: e.target.value })}><option value="">请选择档位</option>{task.rubric_snapshot.levels.map(level => <option value={level.id} key={level.id}>{level.label}（{level.percent}%）：{dimension?.criteria[level.id]}</option>)}</select></label>
              <label>复核理由<textarea disabled={taskReadOnly} rows={3} value={row.reason} onChange={e => editReview(index, { reason: e.target.value })} /></label>
              <label className="v2-checkbox"><input type="checkbox" disabled={taskReadOnly || !row.level_id || !row.reason.trim()} checked={row.reviewed} onChange={e => editReview(index, { reviewed: e.target.checked })} />已核查本维档位、理由与证据</label>
              <p>最近保存得分：{row.score ?? "尚未计算"}{dirty ? "（有修改，保存后由后端重算）" : ""}</p>
              {draft?.review_note && <p>待核查：{draft.review_note}</p>}
              {draft?.evidence.map((ref, i) => <button type="button" disabled={false} key={i} className="v2-quote" onClick={() => setHighlight({ ...ref })}>定位证据：「{ref.quote}」</button>)}
            </fieldset>;
          })}
          {task.review && <p className="v2-total">最近保存总分：<strong>{task.review.total ?? "待计算"}</strong> / 100.00</p>}
          {task.status === "pending_review" && !task.replaced_by && !task.submission_voided && !task.retained_at && <div className="v2-actions"><button disabled={busy} onClick={() => void act(async () => {
            const fields = { ...versionFields(task), dimensions: review.map(({ dimension_id, level_id, reason, reviewed }) => ({ dimension_id, level_id: level_id || null, reason, reviewed })) };
            const saved = completeReview ? await v2<TaskV2>(`tasks/${task.id}/review`, "PATCH", fields) : await v3<TaskV2>(`tasks/${task.id}/review-progress`, "PATCH", fields);
            loadTask(saved);
            if (batch) setBatch(await v2<BatchV2>(`batches/${batch.id}`));
            await refresh(); setNotice(completeReview ? "复核已保存，分值由后端重算。" : "进度已保存，补齐各维档位和理由后才会计分。");
          })}>{completeReview ? "保存复核并重算" : "保存评分进度"}</button>
            <button className="v2-primary" disabled={busy || dirty || !review.length || !completeReview || review.some(row => !row.reviewed)} onClick={() => void act(async () => { loadTask(await v2<TaskV2>(`tasks/${task.id}/confirm`, "POST", versionFields(task))); if (batch) setBatch(await v2<BatchV2>(`batches/${batch.id}`)); await refresh(); setNotice("教师已确认，已写入不可变记录。"); })}>确认并归档</button></div>}
          {(batchIndex >= 0 || nextPending) && <div className="v2-actions">{batchIndex >= 0 && <button disabled={busy} onClick={() => go("results")}>返回本批次</button>}{nextPending && <button disabled={busy} onClick={() => void openRecord(nextPending)}>下一份待复核</button>}</div>}
          {task.status === "confirmed" && <><a href={`/api/v2/tasks/${task.id}/export`} download>下载确认记录 JSON</a>
            <GradeCorrection key={task.id} task={task} onDirty={setCorrectionDirty} onSaved={async () => { await refresh(); if (batch) setBatch(await v2<BatchV2>(`batches/${batch.id}`)); }} />
          </>}
        </section>}

        {!task && <section className="v2-card v2-empty"><h2>等待选择学生提交</h2><p>提交文本后在此生成评分草稿，或从左侧历史记录打开复核。</p></section>}
        {task && !task.retained_at && !task.submission_voided && <LearningReview key={task.id} task={task} onOpen={openRecord} reviewDirty={dirty} onCreated={async value=>{loadTask(value);await refresh();}} onDirty={learningReviewChanged} />}
      </div></div>
    </div>
    <div role="tabpanel" id="detail-results" aria-labelledby="detail-tab-results" hidden={step!=="results"}>
        <section className="v2-card"><h2>同次作业的进度与学情</h2>
          <label>历史批次<select disabled={busy} value={batch?.id || ""} onChange={e => void chooseBatch(e.target.value)}><option value="">请选择批次</option>{batches.filter(b => b.assignment_id === assignment.id).map(b => <option key={b.id} value={b.id}>{b.name}</option>)}</select></label>
          {batch && <><p>{batch.grading_mode === "manual" ? "人工批次" : `${statusName[batch.status]} · 处理结束 ${batch.finished_count}`} · 共 {batch.total_count} 份 · 待复核 {batch.pending_review_count} · 教师确认 {batch.confirmed_count} · 失败 {batch.failed_count}</p>
            {batch.items.some(item => item.status === "failed" && !item.voided) && !assignment.retained_at && <div className="v2-actions">
              <button disabled={busy} onClick={() => void retryFailures()}>重试本批次失败项</button><button disabled={busy} onClick={() => void takeOverFailures()}>将本批次失败项转人工</button>
            </div>}
            <div className="v2-table-wrap"><table><thead><tr><th>匿名提交号</th><th>状态</th><th>最近保存分数</th><th>操作</th></tr></thead><tbody>{batch.items.map(item => <tr key={item.task_id}><td>{item.submission_label}</td><td>{item.voided ? "已作废" : item.status === "pending_review" && item.source === "manual" ? "待人工评分" : statusName[item.status]}{item.error && <p>{item.error.code} · {item.error.message}</p>}</td><td>{item.total ?? "—"}</td><td><button disabled={busy} onClick={() => void openRecord(item.task_id)}>打开复核</button></td></tr>)}</tbody></table></div>
            <label>统计口径<select value={basis} onChange={e => setBasis(e.target.value)}><option value="confirmed">仅教师确认结果</option><option value="working">临时预览（含未确认结果）</option></select></label>
            {analytics && <><p className={analytics.provisional ? "v2-error" : "v2-validation"}>{analytics.provisional ? "临时统计，包含未确认草稿或复核" : "确认统计，只使用不可变确认记录"} · 已分析 {analytics.analyzed} / {analytics.submitted} · 排除 {analytics.excluded} · 均分 {analytics.average_score ?? "暂无"}</p><Chart data={analytics} />
              {analytics.dimensions.map(d => <p key={d.id}>{d.name}：平均 {d.average_score ?? "暂无"} / {d.max_score}，得分率 {d.scoring_rate ?? "暂无"}%</p>)}
              {analytics.rows.map(row => <p key={row.task_id}>{row.submission_label} · 来源：{row.source === "record" ? "确认记录" : row.source === "review" ? "未确认复核" : "AI 草稿"} · {row.total}</p>)}
              <h3>常见薄弱维度（规则统计）</h3>{analytics.common_weaknesses.map(w => <details key={w.dimension_id}><summary>{w.name} · {w.affected_count} 份</summary>{w.reasons.map((r, i) => <p key={i}>{r.submission_label}：{r.reason}</p>)}</details>)}
            </>}
            {batch.confirmed_count > 0 ? <a href={`/api/v2/batches/${batch.id}/export-csv`} download>导出已确认 {batch.confirmed_count} 份 CSV（其他提交不导出）</a> : <p>暂无确认成绩，完成教师复核后可导出 CSV。</p>}
          </>}
        </section>
      {!batch && <p className="v2-validation">请选择当前作业的一个批次查看统计。单份评分与确认JSON可在“提交与复核”中查看。</p>}
      {step === "results" && <LearningResults assignmentId={assignment.id} version={`${task?.id}:${task?.status}:${task?.review_revision}:${records.length}`} onOpen={openRecord} />}
      {step === "results" && <AssignmentGradebook assignmentId={assignment.id} retained={!!assignment.retained_at} onOpen={openRecord}
        onUpdated={async () => { await refresh(); if (batch) setBatch(await v2<BatchV2>(`batches/${batch.id}`)); }} />}
    </div>
    <div role="tabpanel" id="detail-evaluation" aria-labelledby="detail-tab-evaluation" hidden={step!=="evaluation"}>
      {assignment.retained_at ? <p>作业已结课清理，教学评测的数据已移除。</p> : <LearningEvaluation key={assignment.id} assignment={assignment} records={records} onDirty={evaluationChanged} />}
    </div>
  </>;
}
