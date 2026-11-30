"use client";

import { useEffect, useRef, useState, type FormEvent, type SyntheticEvent } from "react";
import { API, classroomRequest, questionTypes, resourceUrl, type Attempt, type Course, type Profile,
  type Progress, type Practice, type QuizResult, type Resource, type TutorReply } from "./model";

export function Learn({ base, course, graph, selected, select, onAsk }: {
  base: string; course: Course; graph: boolean; selected: string; select: (topic: string) => void;
  onAsk: (topic: string, resource: string) => void;
}) {
  const [zoom, setZoom] = useState(100);
  const [video, setVideo] = useState("");
  const [mastery, setMastery] = useState<Record<string, number>>({});
  const [practice, setPractice] = useState<{ topic: string; items: Practice[] }>();
  const [error, setError] = useState("");
  useEffect(() => {
    if (!graph) return;
    let live = true;
    classroomRequest<Profile>(base + "/profile").then(profile => {
      if (live) setMastery(Object.fromEntries(profile.mastery.map(item => [item.topic, item.mastery])));
    }).catch((failure: Error) => { if (live) setError(failure.message); });
    return () => { live = false; };
  }, [graph, base]);
  const topic = course.topics.find(item => item.id === selected) || course.topics[0];
  const resources = graph ? course.resources.filter(item => item.topic === topic?.id) : course.resources;
  const current = resources.find(item => item.id === video && item.kind === "video")
    || (!graph ? resources.find(item => item.kind === "video") : undefined);
  const nodeWidth = 190;
  const positions = new Map(course.chapters.flatMap((chapter, column) => course.topics
    .filter(item => item.chapter === chapter.id).map((item, row) => [item.id, {
      x: 20 + column * 242, y: 65 + row * 52, item,
    }] as const)));
  const canvasWidth = Math.max(300, course.chapters.length * 242);
  const canvasHeight = Math.max(120, ...Array.from(positions.values(), point => point.y + 56));
  return (
    <section className="cl-stack">
      {graph && <article className="cl-card">
        <div className="cl-between"><h2>先修知识图谱</h2>
          <label className="cl-inline">缩放<input type="range" min={60} max={160} step={10}
            value={zoom} onChange={event => setZoom(Number(event.target.value))} />{zoom}%</label>
        </div>
        <p className="cl-muted">{course.topics.length} 个知识点 · {course.edges.length} 条关系。箭头从先修知识指向后续知识。</p>
        <div className="cl-graph">
          <svg role="group" aria-label="章节与知识点" viewBox={`0 0 ${canvasWidth} ${canvasHeight}`}
            width={canvasWidth * zoom / 100} height={canvasHeight * zoom / 100}>
            <defs><marker id="cl-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto">
              <path d="M0 0L10 5L0 10z" fill="#58959a" /></marker></defs>
            {course.chapters.map((chapter, column) => <text className="cl-graph-label" key={chapter.id} x={20 + column * 242} y={38}>{chapter.title}</text>)}
            {course.edges.map(edge => {
              const start = positions.get(edge.prerequisite), end = positions.get(edge.topic);
              if (!start || !end) return null;
              const active = [edge.prerequisite, edge.topic].includes(topic?.id);
              const outside = Math.max(start.x, end.x) + nodeWidth + 28;
              const above = end.x > start.x ? end.x - 18 : outside;
              const endX = end.x > start.x ? end.x : end.x + nodeWidth;
              return <path key={`${edge.prerequisite}-${edge.topic}`}
                d={`M${start.x + nodeWidth} ${start.y + 17} C${above} ${start.y + 17} ${above} ${end.y + 17} ${endX} ${end.y + 17}`}
                stroke={active ? "#137f76" : "#9fb5ba"} strokeWidth={active ? 2.4 : 1}
                opacity={active ? 1 : 0.45} markerEnd="url(#cl-arrow)" fill="none" />;
            })}
            {Array.from(positions.values(), ({ item, x, y }) => <g key={item.id} transform={`translate(${x} ${y})`}
              className="cl-node" role="button" aria-pressed={item.id === topic?.id} aria-label={item.title} data-mastery={mastery[item.id] === undefined ? "unset" : mastery[item.id] >= .7 ? "good" : "weak"}
              tabIndex={0} onClick={() => select(item.id)} onKeyDown={event => {
                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); select(item.id); }
              }}>
              <rect width={nodeWidth} height="34" rx="7" />
              <text x="10" y="22">{item.title.length > 22 ? item.title.slice(0, 21) + "…" : item.title}</text>
            </g>)}
          </svg>
        </div>
      </article>}
      {graph && topic && <article className="cl-card">
        <h2>{topic.title}</h2><p>{topic.summary}</p>
        <p className="cl-muted">学习目标 {topic.goal} · 难度 {topic.difficulty}/5
          {mastery[topic.id] !== undefined && ` · 我的掌握度 ${Math.round(mastery[topic.id] * 100)}%`}</p>
        <p className="cl-muted">直接先修 {course.edges.filter(edge => edge.topic === topic.id)
          .map(edge => course.topics.find(item => item.id === edge.prerequisite)?.title).join("、") || "无"}</p>
        <div className="cl-inline"><button className="cl-quiet" onClick={() => onAsk(topic.id, "")}>围绕此知识点提问</button>
          <button className="cl-quiet" onClick={async () => {
            try {
              const items = await classroomRequest<Practice[]>(`${base}/topics/${topic.id}/practice`);
              setPractice({ topic: topic.id, items }); setError("");
            } catch (failure) { setError((failure as Error).message); }
          }}>查看关联练习</button></div>
        {error && <p role="alert" className="cl-error">{error}</p>}
        {practice?.topic === topic.id && (practice.items.length ? practice.items.map(item => <details key={item.id}>
          <summary>[{questionTypes[item.kind]}] {item.prompt}</summary>
          <p>{item.options.join("；")}</p><p>正确答案 {item.answer.join("；")} · {item.explanation}</p>
        </details>) : <p className="cl-muted">当前知识点还没有练习。</p>)}
      </article>}
      <article className="cl-card">
        <h2>{graph ? "关联资源" : "学习资源"}</h2>
        {current && <Video key={current.id} base={base} resource={current} />}
        {resources.length === 0 && <p className="cl-muted">这里还没有挂接课件。</p>}
        {resources.map(item => <div key={item.id} className="cl-row">
          <div><strong>{item.title}</strong><small>{item.kind === "pdf" ? "PDF 讲义" : "教学视频"}</small></div>
          <div className="cl-inline">
            {item.kind === "pdf" ? <>
              <a className="cl-link" href={resourceUrl(base, item.id)} target="_blank" rel="noreferrer">预览</a>
              <a className="cl-link" href={resourceUrl(base, item.id, null, true)}>下载</a>
            </> : <button className="cl-quiet" onClick={() => setVideo(item.id)}>播放</button>}
            <button className="cl-quiet" onClick={() => onAsk(item.topic, item.id)}>问助教</button>
          </div>
        </div>)}
      </article>
    </section>
  );
}

function Video({ base, resource }: { base: string; resource: Resource }) {
  const [progress, setProgress] = useState<Progress>();
  const [error, setError] = useState("");
  const video = useRef<HTMLVideoElement>(null);
  const details = useRef({ position: 0, started: 0, speed: 1, restoring: true, playing: false, seeking: false });
  const sendQueue = useRef(Promise.resolve());
  const endpoint = `${base}/resources/${resource.id}`;
  const record = (action: string, element: HTMLVideoElement, immediate = false) => {
    const state = details.current;
    if (state.restoring) return;
    const now = performance.now();
    const body = { id: globalThis.crypto.randomUUID(), action, position: element.currentTime,
      start: state.position, speed: state.speed, milliseconds: state.playing
        ? Math.min(15000, Math.round(now - state.started)) : 0 };
    state.position = element.currentTime;
    state.started = now;
    state.speed = element.playbackRate;
    if (immediate) {
      // A small payload can finish after the page has been closed.
      void fetch(API + endpoint + "/video", { method: "POST", keepalive: true, credentials: "same-origin",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => undefined);
      return;
    }
    sendQueue.current = sendQueue.current.then(async () => {
      setProgress(await classroomRequest<Progress>(endpoint + "/video", "POST", body));
      setError("");
    }).catch((failure: Error) => setError(failure.message));
  };
  const exit = useRef(record);
  useEffect(() => { exit.current = record; });
  useEffect(() => {
    let alive = true;
    classroomRequest<Progress>(endpoint + "/position").then(value => {
      if (alive) setProgress(value);
    }).catch((failure: Error) => { if (alive) setError(failure.message); });
    return () => { alive = false; };
  }, [endpoint]);
  const ready = Boolean(progress);
  useEffect(() => {
    if (!ready) return;
    const element = video.current;
    const leave = () => { if (element) exit.current("left", element, true); };
    window.addEventListener("pagehide", leave);
    return () => { window.removeEventListener("pagehide", leave); leave(); };
  }, [ready]);

  function restore(event: SyntheticEvent<HTMLVideoElement>) {
    const element = event.currentTarget;
    if (details.current.restoring) {
      element.currentTime = Math.min(progress?.position || 0, Math.max(0, element.duration - 0.2));
      details.current.position = element.currentTime;
      if (!element.seeking) details.current.restoring = false;
    }
  }

  return <div className="cl-player">
    {progress && <video ref={video} controls playsInline preload="metadata" aria-label={resource.title}
      src={resourceUrl(base, resource.id)} onLoadedMetadata={restore}
      onPlay={event => { record("played", event.currentTarget); details.current.playing = true; }}
      onPause={event => { if (!event.currentTarget.ended) record("paused", event.currentTarget); details.current.playing = false; }}
      onSeeking={() => { details.current.seeking = true; }}
      onSeeked={event => {
        if (details.current.restoring) details.current.restoring = false;
        else record("seeked", event.currentTarget);
        details.current.seeking = false;
      }}
      onRateChange={event => { if (details.current.playing) record("progress", event.currentTarget); record("speed_changed", event.currentTarget); }}
      onTimeUpdate={event => {
        const state = details.current;
        if (!event.currentTarget.seeking && state.playing && !state.seeking && performance.now() - state.started >= 2500)
          record("progress", event.currentTarget);
      }}
      onEnded={event => { record("completed", event.currentTarget); details.current.playing = false; }} />}
    <p className="cl-muted">{resource.title}{progress && ` · 有效观看 ${progress.seconds.toFixed(1)} 秒 · 完成 ${Math.round(progress.completion * 100)}%`}</p>
    {error && <p className="cl-error" role="alert">{error}</p>}
  </div>;
}

export function QuizPanel({ base, course, onProfile }: { base: string; course: Course; onProfile: () => void }) {
  const [attempt, setAttempt] = useState<Attempt>();
  const [answers, setAnswers] = useState<Record<string, string[]>>({});
  const [seconds, setSeconds] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const writes = useRef(Promise.resolve());
  const failedSaves = useRef(new Set<string>());
  const focusedAt = useRef(new Map<string, number>());

  async function start(quiz: string, restart = false) {
    setBusy(true);
    setError("");
    try {
      const value = await classroomRequest<Attempt>(`${base}/quizzes/${quiz}/start${restart ? "?restart=true" : ""}`, "POST");
      setAnswers(value.saved);
      setSeconds(value.remaining_seconds);
      failedSaves.current.clear();
      focusedAt.current.clear();
      setAttempt(value);
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  function save(question: string, value: string[], now: number) {
    if (!attempt || seconds === 0 || busy) return;
    const elapsed = now - (focusedAt.current.get(question) || now);
    focusedAt.current.set(question, now);
    setAnswers(previous => ({ ...previous, [question]: value }));
    writes.current = writes.current.then(async () => {
      try {
        await classroomRequest(`${base}/attempts/${attempt.id}/answers/${question}`, "PUT", {
          value, milliseconds: Math.max(0, Math.min(120000, Math.round(elapsed))),
        });
        failedSaves.current.delete(question);
        setError("");
      } catch (failure) {
        failedSaves.current.add(question);
        setError((failure as Error).message);
      }
    });
  }

  async function submit(timedOut = false) {
    if (!attempt || busy) return;
    setBusy(true);
    try {
      await writes.current;
      if (!timedOut && seconds > 0 && failedSaves.current.size) throw new Error("部分答案保存失败，请修改后重试，再交卷。");
      const result = await classroomRequest<QuizResult>(`${base}/attempts/${attempt.id}/submit`, "POST");
      const hadUnsavedAnswers = failedSaves.current.size > 0;
      setAttempt({ ...attempt, result });
      setError(hadUnsavedAnswers ? "交卷按服务器已收到的答案评分。请核对下方作答记录。" : "");
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }

  const submitRef = useRef(submit);
  useEffect(() => { submitRef.current = submit; });
  useEffect(() => {
    if (!attempt || attempt.result) return;
    let sent = false;
    const timer = setInterval(() => {
      const remaining = Math.max(0, Math.ceil((Date.parse(attempt.deadline) - Date.now()) / 1000));
      setSeconds(remaining);
      if (remaining === 0 && !sent) { sent = true; void submitRef.current(true); }
    }, 400);
    return () => clearInterval(timer);
  }, [attempt]);

  return <section className="cl-card">
    <div className="cl-between"><h2>单元测验</h2>
      {attempt && <button className="cl-quiet" onClick={() => { setAttempt(undefined); setError(""); }}>返回测验列表</button>}</div>
    {error && <p role="alert" className="cl-error">{error}</p>}
    {!attempt && (course.quizzes.length ? course.quizzes.map(quiz => <div className="cl-row" key={quiz.id}>
      <div><strong>{quiz.title}</strong><small>限时 {Math.round(quiz.seconds / 60 * 10) / 10} 分钟 · {quiz.max_attempts} 次作答
        {quiz.opens && ` · ${new Date(quiz.opens).toLocaleString()}开放`}
        {quiz.closes && ` · ${new Date(quiz.closes).toLocaleString()}关闭`}</small></div>
      <button disabled={busy} onClick={() => start(quiz.id)}>开始或继续</button>
    </div>) : <p className="cl-muted">教师还没有发布测验。</p>)}
    {attempt && !attempt.result && <>
      <p className="cl-count" aria-live={seconds === 0 ? "polite" : "off"}>剩余 {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}</p>
      {attempt.questions.map((question, index) => <fieldset key={question.id} className="cl-question"
        disabled={busy || seconds === 0} onFocus={event => {
          if (!focusedAt.current.has(question.id)) focusedAt.current.set(question.id, event.timeStamp);
        }}>
        <legend>{index + 1}. [{questionTypes[question.kind]}] {question.prompt}</legend>
        {question.kind === "blank" ? <input type="text" maxLength={200} aria-label={`第 ${index + 1} 题答案`}
          defaultValue={answers[question.id]?.[0] || ""} onBlur={event => {
            if (event.target.value !== (answers[question.id]?.[0] || "")) save(question.id, event.target.value.trim() ? [event.target.value.trim()] : [], event.timeStamp);
          }} /> : question.options.map(option => <label className="cl-inline" key={option}>
          <input type={question.kind === "multi" ? "checkbox" : "radio"} name={question.id}
            checked={(answers[question.id] || []).includes(option)} onChange={event => {
              const prior = answers[question.id] || [];
              save(question.id, question.kind === "multi" ? (event.target.checked ? [...prior, option] : prior.filter(item => item !== option)) : [option], event.timeStamp);
            }} />{option}
        </label>)}
      </fieldset>)}
      <button onClick={() => submit()} disabled={busy}>{busy ? "正在交卷…" : "提交测验"}</button>
    </>}
    {attempt?.result && <>
      <div className="cl-row"><strong>得分 {attempt.result.score} / 100</strong>
        <div className="cl-inline">{attempt.remaining > 0 && <button className="cl-quiet" disabled={busy}
          onClick={() => start(attempt.quiz, true)}>重新作答</button>}
          <button onClick={onProfile}>查看诊断与复习路径</button></div>
      </div>
      {attempt.result.questions.map(item => <div className="cl-row cl-review" key={item.question}>
        <strong>{item.order}. {item.prompt} · 得分率 {Math.round(item.score * 100)}%</strong>
        <p>作答 {item.supplied.join("；") || "未作答"} · 正确答案 {item.answer.join("；")}</p>
        <p className="cl-muted">修改 {item.edits} 次 · 答题 {Math.round(item.milliseconds / 1000)} 秒</p>
        <details onToggle={event => {
          if (event.currentTarget.open) classroomRequest(`${base}/attempts/${attempt.id}/explanation/${item.question}`, "POST")
            .catch((failure: Error) => setError(failure.message));
        }}><summary>查看解析</summary><p>{item.explanation}</p></details>
      </div>)}
    </>}
  </section>;
}

export function ProfileCards({ base, course, profile, onTopic }: {
  base: string; course: Course; profile: Profile; onTopic?: (topic: string) => void;
}) {
  const title = (id: string) => course.topics.find(item => item.id === id)?.title || id;
  return <>
    <article className="cl-card">
      <div className="cl-between"><h2>学习画像</h2><span className="cl-status">{profile.risk}</span></div>
      <dl className="cl-metrics">
        <div><dt>知识点有测验记录</dt><dd>{profile.mastery.length}</dd></div>
        <div><dt>学习事件</dt><dd>{Object.values(profile.engagement).reduce((left, right) => left + right, 0)}</dd></div>
        <div><dt>有效视频时长</dt><dd>{profile.preference["视频"]} 秒</dd></div>
        <div><dt>资源完成</dt><dd>{profile.activity.resources_read} / {profile.activity.resources_total}</dd></div>
      </dl>
      <p className="cl-muted">近期有活动 {profile.activity.active_days} 天 · 记录类型 {Object.entries(profile.engagement).length} 类</p>
      <p className="cl-muted">活动偏好 {Object.entries(profile.preference_shares)
        .map(([label, share]) => `${label} ${Math.round(share * 100)}%`).join(" · ")}</p>
      {profile.learned.length > 0 && <p>已学资源 {profile.learned.map(resource => resource.title).join("、")}</p>}
      {profile.mastery.map(item => <div className="cl-row" key={item.topic}>
        <div><strong>{title(item.topic)} · {Math.round(item.mastery * 100)}%</strong><small>{item.category}{item.note && ` · ${item.note}`}</small></div>
      </div>)}
    </article>
    <article className="cl-card">
      <h2>复习路径</h2>
      {profile.path.length === 0 ? <p className="cl-muted">完成测验后，系统会按弱项和先修关系推荐复习。</p> :
        <ol className="cl-path">{profile.path.map(step => <li key={step.topic}>
          {onTopic ? <button className="cl-link" onClick={() => onTopic(step.topic)}>{step.title}</button> : <strong>{step.title}</strong>}
          <small>{step.reason}{step.question_count > 0 && ` · 题库有 ${step.question_count} 题`}</small>
          {step.resources.filter(item => item.kind === "pdf").map(item => <a key={item.id} className="cl-link"
            href={resourceUrl(base, item.id)} target="_blank" rel="noreferrer">{item.title}</a>)}
        </li>)}</ol>}
    </article>
    {profile.diagnoses.length > 0 && <article className="cl-card">
      <h2>测验诊断记录</h2>
      {profile.diagnoses.map(item => <details key={item.attempt}>
        <summary>{item.title} · {item.model ? "规则与模型诊断" : "规则诊断"}</summary>
        {item.baseline.topics.map(row => <div className="cl-row" key={row.topic}><strong>{title(row.topic)}</strong>
          <small>{row.category} · 置信度 {Math.round(row.confidence * 100)}% · {row.evidence.length} 条证据</small></div>)}
        {item.baseline.issues.map((issue, index) => <p key={index}>{title(issue.topic)} · {issue.type} · {issue.evidence.length} 条证据</p>)}
        {item.model && <div><p>模型 {item.model.model}</p>
          {item.model.topics.map(row => <p key={row.topic}>{title(row.topic)} · {row.category} · {row.note}</p>)}</div>}
      </details>)}
    </article>}
  </>;
}

export function StudentProfile({ base, course, onTopic }: { base: string; course: Course; onTopic: (topic: string) => void }) {
  const [profile, setProfile] = useState<Profile>();
  const [error, setError] = useState("");
  const URL = base + "/profile";
  useEffect(() => {
    let current = true;
    classroomRequest<Profile>(URL).then(value => { if (current) setProfile(value); })
      .catch((failure: Error) => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [URL]);

  async function acknowledge(id: string) {
    try {
      await classroomRequest(`${base}/interventions/${id}/ack`, "POST");
      setProfile(await classroomRequest<Profile>(URL));
      setError("");
    } catch (failure) { setError((failure as Error).message); }
  }
  return <section className="cl-stack">
    {error && <p className="cl-error" role="alert">{error}</p>}
    {profile && <><ProfileCards base={base} course={course} profile={profile} onTopic={onTopic} />
      <article className="cl-card"><h2>教师复习建议</h2>
        {profile.inbox?.length ? profile.inbox.map(item => <div className="cl-row" key={item.id}>
          <p>{item.message}</p><button className="cl-quiet" disabled={!!item.acknowledged}
            onClick={() => acknowledge(item.id)}>{item.acknowledged ? "已读" : "标记已读"}</button>
        </div>) : <p className="cl-muted">暂无收到的建议。</p>}
      </article>
      <button className="cl-quiet" onClick={() => classroomRequest<Profile>(URL).then(setProfile).catch((failure: Error) => setError(failure.message))}>刷新诊断</button>
    </>}
  </section>;
}

export function Tutor({ base, course, topic, resource, model }: {
  base: string; course: Course; topic: string; resource: string; model: boolean;
}) {
  const [context, setContext] = useState(topic);
  const [source, setSource] = useState(resource);
  const [history, setHistory] = useState<TutorReply[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [rated, setRated] = useState<string[]>([]);
  async function ask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const value = String(new FormData(form).get("question"));
    setError(""); setBusy(true);
    try {
      const reply = await classroomRequest<TutorReply>(base + "/assistant", "POST", {
        question: value, topic: context || null, resource: source || null, previous: history.at(-1)?.event || null,
      });
      setHistory(previous => [...previous, reply]); form.reset();
    } catch (failure) { setError((failure as Error).message); }
    finally { setBusy(false); }
  }
  const mode: Record<string, string> = {
    model: "模型回答", reference: "课程资料摘录", reference_model_unavailable: "模型暂不可用 · 课程资料摘录",
    unavailable: "未找到资料依据",
  };
  return <article className="cl-card">
    <h2>课程助教</h2>
    <p className="cl-muted">{model ? "回答基于课程资料并附出处。模型不可用时展示匹配的资料摘录。" : "离线资料模式可查询课程资料，回答附原文出处。"}</p>
    <div className="cl-stack" aria-live="polite">{history.map(reply => <div className="cl-answer" key={reply.event}>
      <small>{mode[reply.mode] || reply.mode}</small><h3>{reply.question}</h3><p>{reply.answer}</p>
      {reply.sources.map(item => <a className="cl-link" key={item.resource + item.page + item.text.slice(0, 12)}
        href={resourceUrl(base, item.resource, item.page, false, item.seconds)} target="_blank" rel="noreferrer">
        {item.title}{item.page && ` · 第 ${item.page} 页`}{item.seconds !== undefined && ` · ${item.seconds} 秒`}</a>)}
      {rated.includes(reply.event) ? <small>已记录反馈</small> : <div className="cl-inline">
        {[true, false].map(helpful => <button className="cl-quiet" key={String(helpful)} onClick={async () => {
          try {
            await classroomRequest(`${base}/assistant/${reply.event}/feedback`, "POST", { helpful });
            setRated(previous => [...previous, reply.event]);
          } catch (failure) { setError((failure as Error).message); }
        }}>{helpful ? "有帮助" : "没解决问题"}</button>)}
      </div>}
    </div>)}</div>
    <form className="cl-form" onSubmit={ask}>
      <div className="cl-fields">
        <label>当前知识点<select value={context} onChange={event => { setContext(event.target.value); setSource(""); }}>
          <option value="">自动检索</option>{course.topics.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}
        </select></label>
        <label>参考资源<select value={source} onChange={event => setSource(event.target.value)}>
          <option value="">全部资料</option>{course.resources.filter(item => !context || item.topic === context)
            .map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>
      </div>
      <label>问题<textarea name="question" required minLength={2} maxLength={700} placeholder="例如：验证和确认有什么区别？" /></label>
      {error && <p role="alert" className="cl-error">{error}</p>}
      <button type="submit" disabled={busy}>{busy ? "正在检索并作答…" : "发送问题"}</button>
    </form>
  </article>;
}
