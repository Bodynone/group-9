"use client";

import { useEffect, useState } from "react";
import { RubricPreview } from "@/components/rubric-preview";
import type { Assignment, Course, RubricVersion } from "@/lib/grading-v2";

export function TaskSettings({ assignment, versions, courses, busy, onSave, onPublish, onSubmit, onDirty, onLifecycle, onCopy, onRetention }: {
  assignment: Assignment; versions: RubricVersion[]; courses: Course[]; busy: boolean;
  onSave: (form: FormData) => Promise<boolean>; onPublish: () => Promise<boolean>; onSubmit: () => void; onDirty: (dirty: boolean) => void;
  onLifecycle: (action: "close" | "reopen") => Promise<boolean>; onCopy: (form: FormData) => Promise<boolean>;
  onRetention: (body: { mode: "redact" | "delete"; confirm_title: string; confirmed_export: boolean }) => Promise<boolean>;
}) {
  const [fields, setFields] = useState({ title: assignment.title, instructions: assignment.instructions, reference_text: assignment.reference_text, rubric_version_id: assignment.rubric_version_id });
  const [confirming, setConfirming] = useState(false);
  const [retentionMode, setRetentionMode] = useState<"redact" | "delete">(assignment.retention_mode === "redact" ? "delete" : "redact");
  const dirty = Object.entries(fields).some(([key, value]) => value !== assignment[key as keyof typeof fields]);
  const selected = versions.find(v => v.id === fields.rubric_version_id);
  const published = assignment.state === "published";
  useEffect(() => { onDirty(dirty); return () => onDirty(false); }, [dirty, onDirty]);
  return <div className="v2-detail-grid">
    <section className="v2-card" aria-label="任务设置"><h2>任务要求与评分标准</h2>
      <p>{published ? "任务已发布，要求和标准版本已冻结。" : dirty ? "有未保存修改，请先保存再预览发布。" : "任务草稿已保存，发布后才可提交学生文本。"}</p>
      <form onSubmit={e => { e.preventDefault(); void onSave(new FormData(e.currentTarget)); }}>
        <fieldset disabled={published || busy}>
          <label>任务标题<input name="title" required maxLength={200} value={fields.title} onChange={e => setFields({ ...fields, title: e.target.value })} /></label>
          <label>任务要求<textarea aria-label="任务要求" name="instructions" required rows={5} maxLength={10000} value={fields.instructions} onChange={e => setFields({ ...fields, instructions: e.target.value })} /></label>
          <label>参考说明（选填，不作为学生证据）<textarea name="reference_text" rows={3} maxLength={10000} value={fields.reference_text} onChange={e => setFields({ ...fields, reference_text: e.target.value })} /></label>
          <label>本次任务使用的评分标准<select aria-label="本次任务使用的评分标准" name="rubric_version_id" value={fields.rubric_version_id} onChange={e => setFields({ ...fields, rubric_version_id: e.target.value })}>
            {versions.filter(v => v.id === fields.rubric_version_id || (v.state === "published" && !v.archived && !v.rubric_archived)).map(v => <option key={v.id} value={v.id}>{v.definition.title} · v{v.version_no}{v.archived || v.rubric_archived ? "（已归档，保留原绑定）" : ""}</option>)}
          </select></label>
        </fieldset>
        {!published && <button type="submit" disabled={busy || !dirty}>保存任务修改</button>}
      </form>
      {published ? <div className="v2-actions">
        {!assignment.closed_at && <button className="v2-primary" type="button" disabled={busy} onClick={onSubmit}>开始提交学生作业</button>}
        {!assignment.retained_at && <button type="button" disabled={busy} onClick={() => {
          if (assignment.closed_at) void onLifecycle("reopen");
          else if (window.confirm("关闭收取后将停止接收新提交与修改稿。确定关闭？")) void onLifecycle("close");
        }}>{assignment.closed_at ? "重新开放收取" : "关闭作业收取"}</button>}
      </div>
        : <button className="v2-primary" type="button" disabled={busy || dirty} onClick={() => setConfirming(true)}>预览并发布任务</button>}
      <details className="v2-dimension"><summary>复制为新作业</summary>
        <form onSubmit={e => { e.preventDefault(); void onCopy(new FormData(e.currentTarget)); }}>
          <label>目标课程<select name="course_id" required defaultValue={courses.some(course => course.id === assignment.course_id && !course.archived) ? assignment.course_id : ""}>
            <option value="">选择课程</option>{courses.filter(course => !course.archived).map(course => <option key={course.id} value={course.id}>{course.name}</option>)}
          </select></label>
          <label>新作业量表<select name="rubric_version_id" required defaultValue={selected?.state === "published" && !selected.archived && !selected.rubric_archived ? selected.id : ""}>
            <option value="">选择已发布的量表</option>{versions.filter(version => version.state === "published" && !version.archived && !version.rubric_archived).map(version => <option key={version.id} value={version.id}>{version.definition.title} · v{version.version_no}</option>)}
          </select></label>
          <button type="submit" disabled={busy || dirty}>复制并保存草稿</button>
        </form>
      </details>
      {assignment.closed_at && assignment.retention_mode !== "delete" && <details className="v2-dimension"><summary>结课数据清理</summary>
        <form onSubmit={event => {
          event.preventDefault();
          const data = new FormData(event.currentTarget);
          if (!window.confirm(retentionMode === "delete" ? "删除本作业提交、成绩和评测数据？此操作无法撤销。" : "移除学生原文、评语、名单及评测内容？此操作无法撤销。")) return;
          void onRetention({ mode: retentionMode, confirm_title: String(data.get("title")), confirmed_export: data.get("exported") === "on" });
        }}>
          <p>先保存成绩与反馈存档。按本课程的留存规则清理旧备份和下载文件。</p>
          <label>清理方式<select value={retentionMode} onChange={event => setRetentionMode(event.target.value as typeof retentionMode)}>
            {assignment.retention_mode !== "redact" && <option value="redact">脱敏归档，保留得分</option>}<option value="delete">删除提交、成绩及评测</option>
          </select></label>
          <label>输入完整作业标题<input name="title" required maxLength={200} /></label>
          <label className="v2-checkbox"><input name="exported" type="checkbox" required />已导出并保存所需存档</label>
          <button type="submit" disabled={busy}>执行结课清理</button>
        </form>
      </details>}
      {confirming && <div role="dialog" aria-label="发布任务前确认" className="v2-validation"><h3>确认本次作业任务</h3>
        <p><strong>{assignment.title}</strong></p><p>{assignment.instructions}</p><p>评分标准：{selected?.definition.title} · v{selected?.version_no}</p>
        <p>发布后冻结以上要求与标准版本，不会自动调用模型。</p><div className="v2-actions">
          <button type="button" disabled={busy} onClick={() => void onPublish().then(ok => { if (ok) setConfirming(false); })}>确认发布任务</button>
          <button type="button" disabled={busy} onClick={() => setConfirming(false)}>返回检查</button></div></div>}
    </section>
    {selected && <RubricPreview definition={selected.definition} total={selected.total_score} />}
  </div>;
}
