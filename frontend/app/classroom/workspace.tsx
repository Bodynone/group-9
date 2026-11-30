"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { BookOpen, ChartNoAxesCombined, CircleHelp, ClipboardList, GraduationCap, LibraryBig, LogOut, Network } from "lucide-react";
import { classroomRequest, type Course, type Session } from "./model";
import { Learn, QuizPanel, StudentProfile, Tutor } from "./student";
import { TeacherDashboard, TeacherSetup } from "./teacher";

export function ClassroomWorkspace() {
  const [session, setSession] = useState<Session | null>(null);
  const [courseId, setCourseId] = useState("");
  const [course, setCourse] = useState<Course | null>(null);
  const [tab, setTab] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [signing, setSigning] = useState(false);
  const [topic, setTopic] = useState("");
  const [resource, setResource] = useState("");
  const [revision, setRevision] = useState(0);
  const base = `/courses/${courseId}`;
  const teacher = session?.user.role === "teacher";
  const tabs = teacher
    ? [{ id: "dashboard", title: "学情看板", icon: ChartNoAxesCombined }, { id: "setup", title: "课程管理", icon: LibraryBig }]
    : [{ id: "learn", title: "学习资源", icon: BookOpen }, { id: "graph", title: "知识图谱", icon: Network },
       { id: "quiz", title: "单元测验", icon: ClipboardList }, { id: "profile", title: "画像与路径", icon: ChartNoAxesCombined },
       { id: "assistant", title: "课程助教", icon: CircleHelp }];

  function applySession(value: Session) {
    setSession(value);
    setCourseId(value.courses[0]?.id || "");
    setTab(value.user.role === "teacher" ? "dashboard" : "learn");
  }

  useEffect(() => {
    let current = true;
    classroomRequest<Session>("/me").then(value => { if (current) applySession(value); })
      .catch(() => undefined).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, []);

  useEffect(() => {
    if (!courseId) return;
    let current = true;
    classroomRequest<Course>(base).then(value => { if (current) setCourse(value); })
      .catch((failure: Error) => { if (current) setError(failure.message); });
    return () => { current = false; };
  }, [base, courseId, revision]);

  async function signIn(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError("");
    setSigning(true);
    try {
      await classroomRequest("/login", "POST", Object.fromEntries(form));
      applySession(await classroomRequest<Session>("/me"));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setSigning(false);
    }
  }

  async function signOut() {
    try {
      await classroomRequest("/logout", "POST");
      setSession(null);
      setCourseId("");
      setCourse(null);
      setTopic("");
      setResource("");
      setError("");
    } catch (failure) {
      setError((failure as Error).message);
    }
  }

  if (loading) return <main className="cl-shell cl-login"><p role="status">正在加载课堂…</p></main>;
  if (!session) return (
    <main className="cl-shell cl-login">
      <section className="cl-login-intro">
        <div className="cl-brand"><GraduationCap aria-hidden /> 阅见课堂</div>
        <h1>学习留下记录<br />复习有据可循</h1>
        <p>学生学习、参加测验并查看复习路径。教师可以跟踪班级学情，发送复习建议。</p>
      </section>
      <section className="cl-card cl-signin">
        <h2>登录课堂</h2>
        <form onSubmit={signIn}>
          <label>账号<input name="login" required autoComplete="username" /></label>
          <label>密码<input name="password" type="password" required autoComplete="current-password" /></label>
          <button type="submit" disabled={signing}>{signing ? "验证中…" : "登录"}</button>
        </form>
        {error && <p role="alert" className="cl-error">{error}</p>}
      </section>
    </main>
  );

  return (
    <main className="cl-shell">
      <header className="cl-bar">
        <div className="cl-brand"><GraduationCap aria-hidden /> 阅见课堂</div>
        <div className="cl-inline">
          <span>{session.user.name} · {teacher ? "教师" : "学生"}</span>
          <button className="cl-quiet" onClick={signOut}><LogOut aria-hidden width={16} />退出</button>
        </div>
      </header>
      <div className="cl-banner">
        <h1>{course?.title || "我的课程"}</h1>
        <div className="cl-inline">
          {session.courses.length > 0 && <label className="cl-inline">课程<select value={courseId} onChange={event => {
            setCourse(null); setTopic(""); setResource(""); setCourseId(event.target.value);
          }}>{session.courses.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select></label>}
          {teacher && <Link className="cl-link" href="/v2">作业评阅工作台</Link>}
        </div>
      </div>
      {error && <p role="alert" className="cl-error">{error}</p>}
      {course && <nav className="cl-nav" aria-label="课堂功能">
        {tabs.map(({ id, title, icon: Icon }) => <button aria-current={id === tab ? "page" : undefined}
          key={id} onClick={() => setTab(id)}><Icon width={19} aria-hidden />{title}</button>)}
      </nav>}
      <div className="cl-content" key={courseId}>
        {teacher && (!course || tab === "setup") && <TeacherSetup base={base} course={course} onChange={id => {
          setRevision(value => value + 1);
          if (id) {
            classroomRequest<Session>("/me").then(value => { setSession(value); setCourse(null); setCourseId(id); })
              .catch((failure: Error) => setError(failure.message));
          }
        }} />}
        {course && tab === "dashboard" && <TeacherDashboard base={base} course={course} />}
        {course && (tab === "learn" || tab === "graph") && <Learn base={base} course={course} graph={tab === "graph"}
          selected={topic} select={setTopic} onAsk={(id, source) => { setTopic(id); setResource(source); setTab("assistant"); }} />}
        {course && tab === "quiz" && <QuizPanel base={base} course={course} onProfile={() => setTab("profile")} />}
        {course && tab === "profile" && <StudentProfile base={base} course={course} onTopic={id => { setTopic(id); setTab("graph"); }} />}
        {course && tab === "assistant" && <Tutor base={base} course={course} topic={topic} resource={resource}
          model={session.model_configured} />}
        {!teacher && !course && <p className="cl-muted">{courseId ? "正在读取课程…" : "暂未加入课程，请联系任课教师。"}</p>}
      </div>
    </main>
  );
}
