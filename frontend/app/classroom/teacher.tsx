"use client";

import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { classroomRequest, questionTypes, type Course, type Dashboard, type LearningEvent, type Profile, type Question } from "./model";
import { ProfileCards } from "./student";

function ActionForm({ children, label, perform, className = "cl-form" }: {
  children: ReactNode; label: string; perform: (data: FormData) => Promise<void>; className?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [ok, setOk] = useState(false);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    setBusy(true);
    setMessage("");
    try {
      await perform(new FormData(form));
      form.reset();
      setOk(true);
      setMessage("已保存。");
    } catch (failure) {
      setOk(false);
      setMessage((failure as Error).message);
    } finally { setBusy(false); }
  }
  return <form onSubmit={submit} className={className}>
    {children}<button disabled={busy} type="submit">{busy ? "正在保存…" : label}</button>
    {message && <p role={ok ? "status" : "alert"} className={ok ? "cl-muted" : "cl-error"}>{message}</p>}
  </form>;
}

function TopicOptions({ course }: { course: Course }) {
  return course.topics.map(item => <option value={item.id} key={item.id}>{item.title}</option>);
}

export function TeacherSetup({ base, course, onChange }: {
  base: string; course: Course | null; onChange: (id?: string) => void;
}) {
  const [bank, setBank] = useState<(Question & { difficulty: number })[]>([]);
  const [bankError, setBankError] = useState("");
  useEffect(() => {
    if (!course) return;
    let current = true;
    classroomRequest<(Question & { difficulty: number })[]>(base + "/bank")
      .then(value => { if (current) setBank(value); })
      .catch((failure: Error) => { if (current) setBankError(failure.message); });
    return () => { current = false; };
  }, [base, course]);

  const lines = (input: FormDataEntryValue | null) =>
    String(input || "").split(/\r?\n/).map(value => value.trim()).filter(Boolean);
  const action = (path: string, transform = (data: FormData): unknown => Object.fromEntries(data)) =>
    async (data: FormData) => { await classroomRequest(base + path, "POST", transform(data)); onChange(); };

  return <section className="cl-stack">
    <article className="cl-card">
      <h2>课程</h2>
      <ActionForm className="cl-form cl-fields" label="新建课程" perform={async data => {
        const result = await classroomRequest<{ id: string }>("/courses", "POST", Object.fromEntries(data));
        onChange(result.id);
      }}>
        <label>课程名称<input name="title" required maxLength={200} /></label>
      </ActionForm>
    </article>
    {course && <>
      <article className="cl-card">
        <h2>开通学生账号</h2>
        <ActionForm label="开通并加入本课程" perform={action("/students")}>
          <div className="cl-fields">
            <label>显示姓名<input name="name" required maxLength={200} /></label>
            <label>学生账号<input name="login" required minLength={3} maxLength={40} pattern="[A-Za-z0-9][A-Za-z0-9_.\-]{2,39}" /></label>
            <label>初始密码<input name="password" required minLength={10} maxLength={128} type="password" autoComplete="new-password" /></label>
          </div>
        </ActionForm>
      </article>
      <article className="cl-card">
        <h2>课程结构与先修关系</h2>
        <div className="cl-columns">
          <ActionForm label="新增章节" perform={action("/chapters")}>
            <label>新章节名称<input name="title" required maxLength={200} /></label>
          </ActionForm>
          {course.chapters.length > 0 && <ActionForm label="新增知识点" perform={async data => {
            const chapter = data.get("chapter");
            data.delete("chapter");
            await action(`/chapters/${chapter}/topics`, values => ({
              ...Object.fromEntries(values), difficulty: Number(values.get("difficulty")),
            }))(data);
          }}>
            <label>所属章节<select name="chapter">{course.chapters.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
            <label>知识点名称<input name="title" required maxLength={200} /></label>
            <label>知识点说明<textarea name="summary" required minLength={4} maxLength={2500} /></label>
            <label>难度（1–5）<input name="difficulty" type="number" min={1} max={5} defaultValue={2} required /></label>
            <label>认知层级<select name="goal" defaultValue="应用">{["记忆", "理解", "应用", "分析", "评价", "创造"]
              .map(level => <option key={level}>{level}</option>)}</select></label>
          </ActionForm>}
          {course.topics.length > 1 && <ActionForm label="添加先修关系" perform={action("/edges")}>
            <label>先修知识点<select name="prerequisite"><TopicOptions course={course} /></select></label>
            <label>后续知识点<select name="topic"><TopicOptions course={course} /></select></label>
          </ActionForm>}
        </div>
      </article>
      {course.topics.length > 0 && <article className="cl-card">
        <h2>上传课件</h2>
        <ActionForm label="保存 PDF 课件" perform={async data => {
          const params = new URLSearchParams({ title: String(data.get("title")), topic: String(data.get("topic")) });
          await classroomRequest(base + "/resources/pdf?" + params, "POST", data.get("pdf"));
          onChange();
        }}>
          <div className="cl-fields">
            <label>课件名称<input name="title" required maxLength={200} /></label>
            <label>关联知识点<select name="topic"><TopicOptions course={course} /></select></label>
            <label>带文字层的 PDF<input type="file" name="pdf" accept="application/pdf,.pdf" required /></label>
          </div>
        </ActionForm>
      </article>}
      {course.topics.length > 0 && <article className="cl-card">
        <h2>上传教学视频</h2>
        <ActionForm label="保存 MP4 视频" perform={async data => {
          const params = new URLSearchParams({ title: String(data.get("title")), topic: String(data.get("topic")) });
          await classroomRequest(base + "/resources/video?" + params, "POST", data.get("video"));
          onChange();
        }}>
          <div className="cl-fields">
            <label>视频名称<input name="title" required maxLength={200} /></label>
            <label>关联知识点<select name="topic"><TopicOptions course={course} /></select></label>
            <label>MP4 视频（24 MB 以内）<input type="file" name="video" accept="video/mp4,.mp4" required /></label>
          </div>
        </ActionForm>
      </article>}
      <article className="cl-card">
        <h2>题库与发布测验</h2>
        {bankError && <p role="alert" className="cl-error">{bankError}</p>}
        <p className="cl-muted">当前课程题库 {bank.length} 题</p>
        {course.topics.length > 0 && <details><summary>录入新题</summary>
          <ActionForm label="保存试题" perform={action("/bank", data => ({
            ...Object.fromEntries(data), options: lines(data.get("options")), answer: lines(data.get("answer")),
            difficulty: Number(data.get("difficulty")),
          }))}>
            <div className="cl-fields">
              <label>知识点<select name="topic"><TopicOptions course={course} /></select></label>
              <label>题型<select name="kind">{Object.entries(questionTypes).map(([kind, name]) =>
                <option key={kind} value={kind}>{name}</option>)}</select></label>
              <label>难度（1–5）<input name="difficulty" type="number" min={1} max={5} defaultValue={2} required /></label>
            </div>
            <label>题干<textarea name="prompt" minLength={4} maxLength={1000} required /></label>
            <label>选项（每行一项，判断与填空可留空）<textarea name="options" /></label>
            <label>正确答案（每行一项）<textarea name="answer" required /></label>
            <label>题目解析<textarea name="explanation" minLength={3} maxLength={1500} required /></label>
          </ActionForm>
        </details>}
        {bank.length > 0 && <ActionForm label="发布测验" perform={action("/quizzes", data => ({
          title: data.get("title"), questions: data.getAll("question"), seconds: Number(data.get("seconds")),
          max_attempts: Number(data.get("max_attempts")),
          ...Object.fromEntries(["opens", "closes"].flatMap(name => {
            const value = String(data.get(name) || "");
            return value ? [[name, new Date(value).toISOString()]] : [];
          })),
        }))}>
          <div className="cl-fields">
            <label>测验名称<input name="title" required maxLength={200} /></label>
            <label>限时（秒）<input type="number" name="seconds" min={30} max={7200} defaultValue={300} required /></label>
            <label>作答次数<input type="number" name="max_attempts" min={1} max={5} defaultValue={1} required /></label>
            <label>开放时间（可选）<input type="datetime-local" name="opens" /></label>
            <label>关闭时间（可选）<input type="datetime-local" name="closes" /></label>
          </div>
          <details><summary>从题库选题</summary>
            <fieldset className="cl-question cl-scrolling">
              <legend>试题</legend>
              {bank.map(item => <label className="cl-inline" key={item.id}>
                <input type="checkbox" name="question" value={item.id} />[{questionTypes[item.kind]}] {item.prompt}
              </label>)}
            </fieldset>
          </details>
        </ActionForm>}
      </article>
    </>}
  </section>;
}

const verbs: Record<string, string> = {
  played: "开始观看", paused: "暂停", seeked: "调整视频进度", speed_changed: "调整倍速",
  progress: "播放进度", completed: "看完视频", ended: "播放结束", left: "离开视频",
  viewed: "预览课件", downloaded: "下载课件", asked: "询问助教", started: "开始测验",
  answered: "保存答案", submitted: "提交测验", graded: "题目评分", intervention_sent: "发送复习建议",
  intervention_acknowledged: "阅读复习建议", diagnosis_model_unavailable: "模型诊断暂不可用",
};

export function TeacherDashboard({ base, course }: { base: string; course: Course }) {
  const [board, setBoard] = useState<Dashboard>();
  const [selection, setSelection] = useState("");
  const [profile, setProfile] = useState<Profile>();
  const [events, setEvents] = useState<LearningEvent[]>([]);
  const [filter, setFilter] = useState("");
  const [chapter, setChapter] = useState("");
  const [revision, setRevision] = useState(0);
  const [error, setError] = useState("");
  const [hintTopic, setHintTopic] = useState("");
  const [hintEvidence, setHintEvidence] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const title = (id: string) => course.topics.find(item => item.id === id)?.title || id;

  useEffect(() => {
    let current = true;
    classroomRequest<Dashboard>(base + "/dashboard").then(value => { if (current) setBoard(value); })
      .catch((failure: Error) => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [base, revision]);

  useEffect(() => {
    if (!selection) return;
    let current = true;
    const query = new URLSearchParams({ actor: selection, ...(filter ? { topic: filter } : {}) });
    Promise.all([classroomRequest<Profile>(`${base}/students/${selection}`),
      classroomRequest<LearningEvent[]>(`${base}/events?${query}`)]).then(([summary, entries]) => {
      if (current) { setProfile(summary); setEvents(entries); }
    }).catch((failure: Error) => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [base, selection, filter, revision]);

  return <section className="cl-stack">
    {error && <p className="cl-error" role="alert">{error}</p>}
    {board && <>
      <article className="cl-card">
        <div className="cl-between"><h2>班级学情看板</h2><button className="cl-quiet" onClick={() => setRevision(value => value + 1)}>刷新看板</button></div>
        <dl className="cl-metrics">
          <div><dt>学生人数</dt><dd>{board.roster.length}</dd></div>
          <div><dt>近 7 天活跃</dt><dd>{board.active}</dd></div>
          <div><dt>完成的学生 × 资源</dt><dd>{board.resource_completions} / {board.resource_opportunities}</dd></div>
          <div><dt>测验平均分</dt><dd>{board.average ?? "—"}</dd></div>
        </dl>
        <div className="cl-columns">
          <div><h3>成绩分布</h3>{Object.entries(board.distribution).map(([label, count]) => <div className="cl-row" key={label}>
            <span>{label} 分</span><strong>{count} 份</strong>
          </div>)}</div>
          <div><h3>重点难点</h3>
            <label>查看章节<select value={chapter} onChange={event => setChapter(event.target.value)}>
              <option value="">所有章节</option>{course.chapters.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
            </select></label>
            {board.weak.filter(item => !chapter || item.chapter === chapter).length ? board.weak
              .filter(item => !chapter || item.chapter === chapter).slice(0, 5).map(item => <div className="cl-row" key={item.topic}>
              <div><strong>{item.title}</strong><small>{item.affected}/{item.observed} 人需要复习 · {Object.entries(item.groups).map(([label, count]) => `${label} ${count} 人`).join("、")}</small>
                <small>助教提问 {item.signals.asked || 0} 次 · 视频拖动 {item.signals.seeked || 0} 次</small></div>
            </div>) : <p className="cl-muted">暂无需要复习的知识点。</p>}
            <h3>先修重点</h3>
            <p className="cl-muted">{board.key_topics.length ? board.key_topics.map(item => `${item.title}（${item.dependents} 个后续知识点）`).join("、") : "还没有可分析的先修关系。"}</p>
          </div>
        </div>
      </article>
      <article className="cl-card">
        <h2>掌握度热力图</h2>
        <p className="cl-muted">单元测验得分率。横线表示该学生暂无测验记录。</p>
        <div className="cl-graph">
          <table><thead><tr><th scope="col">知识点</th><th scope="col">班级均值</th>{board.roster.map(item => <th scope="col" key={item.id}>{item.name}</th>)}</tr></thead>
            <tbody>{board.heatmap.map(item => <tr key={item.topic}><th scope="row">{item.title}</th>
              <td>{item.average === null ? "—" : `${Math.round(item.average * 100)}%`}</td>
              {item.values.map((value, index) => <td key={board.roster[index].id} data-level={value === null ? "none" : value >= 0.7 ? "good" : "weak"}>
                {value === null ? "—" : `${Math.round(value * 100)}%`}
              </td>)}</tr>)}</tbody></table>
        </div>
        <details><summary>查看单题统计</summary>
          {board.questions.length ? board.questions.map(item => <div key={item.id} className="cl-row">
            <div><strong>{item.prompt}</strong>
              <small>正确率 {Math.round(item.correct_rate * 100)}% · 平均 {Math.round(item.average_milliseconds / 1000)} 秒 · {item.n} 份</small>
              <small>选项占比 {Object.entries(item.options).map(([choice, share]) => `${choice} ${Math.round(share * 100)}%`).join("；") || "无"}</small>
              <small>错误答案 {Object.entries(item.errors).map(([choice, count]) => `${choice}（${count} 次）`).join("；") || "无"}</small>
            </div>
          </div>) : <p className="cl-muted">暂无已交答卷。</p>}
        </details>
      </article>
      <article className="cl-card">
        <h2>查看学生档案</h2>
        <label htmlFor="cl-dashboard-student">学生</label><select id="cl-dashboard-student" value={selection} onChange={event => {
          setSelection(event.target.value); setProfile(undefined); setEvents([]); setFilter(""); setHintTopic(""); setHintEvidence([]); setMessage("");
        }}>
          <option value="">选择学生</option>{board.roster.map(item => <option key={item.id} value={item.id}>{item.name} · {item.login}</option>)}
        </select>
      </article>
    </>}
    {selection && profile && <>
      <ProfileCards base={base} course={course} profile={profile} />
      <article className="cl-card">
        <h2>个人学习轨迹</h2>
        <label>筛选知识点<select value={filter} onChange={event => setFilter(event.target.value)}>
          <option value="">全部事件</option><TopicOptions course={course} />
        </select></label>
        <div className="cl-scrolling">
          {events.map(event => <details key={event.id}><summary>{new Date(event.timestamp).toLocaleString()} · {verbs[event.verb] || event.verb}
            {event.topic && ` · ${title(event.topic)}`}</summary>
            <code>{event.id}</code><pre>{JSON.stringify(event.result, null, 2)}</pre>
          </details>)}
          {!events.length && <p className="cl-muted">没有匹配的事件。</p>}
        </div>
      </article>
      <article className="cl-card">
        <h2>查看并发送复习建议</h2>
        {profile.path.length > 0 && <button className="cl-quiet" onClick={() => {
          const target = profile.path.find(step => step.evidence.length) || profile.path[0];
          const first = profile.path[0];
          setHintTopic(target.topic);
          setHintEvidence(target.evidence);
          setMessage(`学习目标：掌握「${target.title}」。${target.reason}。请从「${first.title}」开始复习，并写一道关联练习的解题依据。下次测验关注该知识点的得分率。`);
        }}>使用推荐路径草拟</button>}
        {hintEvidence.length > 0 && <details><summary>核对建议引用的答题事件</summary>
          {hintEvidence.map(id => <p key={id}><code>{id}</code></p>)}</details>}
        <ActionForm label="确认并发送给该学生" perform={async data => {
          await classroomRequest(base + "/interventions", "POST", { student: selection, ...Object.fromEntries(data) });
          setMessage(""); setHintEvidence([]); setRevision(value => value + 1);
        }}>
          <label>建议知识点<select name="topic" value={hintTopic} required onChange={event => setHintTopic(event.target.value)}>
            <option value="">选择知识点</option><TopicOptions course={course} />
          </select></label>
          <div><label htmlFor="cl-intervention-message">复习建议</label>
            <textarea id="cl-intervention-message" name="message" value={message} onChange={event => setMessage(event.target.value)} required minLength={6} maxLength={1500} />
          </div>
        </ActionForm>
        {profile.interventions?.map(item => <div className="cl-row" key={item.id}><div><span>{item.message}</span>
          {item.followup && <small>同知识点得分率
            {item.followup.before ? ` · 干预前 ${Math.round(item.followup.before.mastery * 100)}%` : " · 干预前暂无测验"}
            {item.followup.after ? ` · 干预后 ${Math.round(item.followup.after.mastery * 100)}%` : " · 等待后续测验"}
          </small>}</div>
          <strong>{item.acknowledged ? "已读" : "未读"}</strong></div>)}
      </article>
      {profile.diagnoses.length > 0 && <article className="cl-card">
        <h2>手动请求诊断</h2>
        {profile.diagnoses.map(item => <div className="cl-row" key={item.attempt}>
          <span>{item.title}</span>
          <button className="cl-quiet" onClick={async () => {
            try {
              await classroomRequest(`${base}/students/${selection}/diagnose/${item.attempt}`, "POST");
              setRevision(value => value + 1); setError("");
            } catch (failure) { setError((failure as Error).message); }
          }}>诊断此答卷</button>
        </div>)}
      </article>}
    </>}
  </section>;
}
