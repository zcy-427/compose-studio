import React, { useState as S, useRef as R, useEffect as E } from "react";
import { createRoot } from "react-dom/client";
import { parseDocument, stringify } from "yaml";
import {
  siNginx,
  siSpringboot,
  siPostgresql,
  siRedis,
  siMysql,
  siDocker,
} from "simple-icons";
import {
  Boxes,
  Box,
  PanelLeft,
  PanelRight,
  Columns2,
  Workflow,
  Code2,
  FileCode2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Plus,
  Minus,
  Undo2,
  Redo2,
  Download,
  Save,
  Sun,
  Moon,
  Settings2,
  Search,
  Layers,
  Maximize,
  GitCompareArrows,
  Check,
  CheckCircle2,
  CircleAlert,
  TriangleAlert,
  Network,
  FolderOpen,
  History,
  HardDrive,
  SlidersHorizontal,
  X,
  Upload,
  ArrowUpRight,
  Copy,
  Database,
  Globe,
  Server,
  MousePointer2,
  Hand,
  LayoutGrid,
  GripVertical,
  ArrowRight,
  GitBranch,
} from "lucide-react";

const sample = [
  'services:\n  web:\n    image: nginx:1.27-alpine\n    ports:\n      - "127.0.0.1:8080:80"\n    depends_on: [api]\n  api:\n    image: shop-api:1.4.0\n    depends_on: [postgres, redis]\n  postgres:\n    image: postgres:16-alpine\n    volumes:\n      - pgdata:/var/lib/postgresql/data\n  redis:\n    image: redis:7-alpine\nvolumes:\n  pgdata: {}\n',
  '# 开发环境覆盖配置\nservices:\n  api:\n    ports:\n      - "127.0.0.1:8080:80"\n    environment:\n      SPRING_PROFILES_ACTIVE: dev\n      SERVER_PORT: 80\n      DB_HOST: postgres\n      REDIS_HOST: redis\n    restart: unless-stopped\n\n  postgres:\n    ports:\n      - "5432:5432"\n\n  redis:\n    ports:\n      - "6379:6379"\n',
  "# 生产环境覆盖配置\nservices:\n  api:\n    environment:\n      SPRING_PROFILES_ACTIVE: prod\n      SERVER_PORT: 80\n    restart: always\n",
];
const names = ["compose.yaml", "compose.dev.yaml", "compose.prod.yaml"];
const icons = [siNginx, siSpringboot, siPostgresql, siRedis, siMysql, siDocker];
const catalog = [
  "nginx:1.27-alpine",
  "shop-api:1.4.0",
  "postgres:16-alpine",
  "redis:7-alpine",
  "mysql:8",
  "alpine:latest",
];
function Logo({ img, size = 23 }) {
  let n = Math.max(
      0,
      catalog.findIndex((v) => img?.split(":")[0] === v.split(":")[0]),
    ),
    s =
      icons[
        catalog.some((v) => img?.split(":")[0] === v.split(":")[0]) ? n : 5
      ];
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      style={{ color: s === siMysql ? "#2486a6" : "#" + s.hex }}
    >
      <path fill="currentColor" d={s.path} />
    </svg>
  );
}
function Btn({ title, icon: I, on, action, children, cls = "", disabled }) {
  return (
    <button
      title={title}
      aria-label={title}
      disabled={disabled}
      className={cls + (on ? " active" : "")}
      onClick={action}
    >
      {I && <I />}
      {children}
    </button>
  );
}
function model(files, env) {
  let services = Object.create(null),
    issues = [],
    used = Object.create(null);
  for (let f of [0, env]) {
    let doc = parseDocument(files[f]);
    if (doc.errors.length)
      throw {
        msg: "YAML 语法错误：" + doc.errors[0].message.split("\n")[0],
        f,
        line: doc.errors[0].linePos?.[0].line - 1,
      };
    let data = doc.toJS({ maxAliasCount: 50 });
    if (
      !data?.services ||
      Array.isArray(data.services) ||
      typeof data.services !== "object"
    )
      throw { msg: "需要 services 映射", f };
    for (let [id, v] of Object.entries(data.services)) {
      if (
        !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*$/.test(id) ||
        (v?.image != null && typeof v.image !== "string") ||
        (Array.isArray(v?.depends_on) &&
          v.depends_on.some((x) => typeof x !== "string")) ||
        !v ||
        typeof v !== "object" ||
        Array.isArray(v) ||
        (v.ports && !Array.isArray(v.ports))
      )
        throw { msg: "请检查 " + id + " 的服务定义", f };
      let old = services[id] || { ports: [], refs: {} };
      let ports = (v.ports || []).map((p, i) => {
        let node = doc.getIn(["services", id, "ports", i], true),
          [a, b] = node.range;
        let parts = String(p).split(":"),
          target = parts.pop(),
          host = parts.pop(),
          ip = parts.join(":") || "0.0.0.0";
        if (
          !/^\d+(\/tcp)?$/.test(target) ||
          (host && (!/^\d+$/.test(host) || +host > 65535))
        )
          throw { msg: "原型仅支持短格式 TCP 端口", f };
        return {
          id,
          f,
          a,
          b,
          ip,
          host,
          target,
          line: files[f].slice(0, a).split("\n").length - 1,
        };
      });
      services[id] = {
        ...old,
        ...v,
        ports: [...old.ports, ...ports],
        refs: { ...old.refs, [f]: doc.getIn(["services", id], true).range[0] },
      };
    }
  }
  for (let [id, v] of Object.entries(services)) {
    v.deps = Array.isArray(v.depends_on)
      ? v.depends_on
      : Object.keys(v.depends_on || {});
    for (let p of v.ports) {
      if (!p.host) continue;
      let k = p.ip + ":" + p.host;
      if (used[k] && used[k].id !== id)
        issues.push({
          ...p,
          other: used[k].id,
          msg:
            "端口冲突：" +
            k +
            " 已被 " +
            used[k].id +
            " 和 " +
            id +
            " 同时使用",
        });
      used[k] = p;
    }
    for (let d of v.deps)
      if (!Object.hasOwn(services, d))
        issues.push({ msg: id + " 依赖未定义的服务 " + d, id, f: 0 });
  }
  return { services, issues };
}
function highlight(t) {
  return t.split("\n").map((l, i) => {
    let m = l.match(/^(\s*[\w.-]+:)(.*)$/);
    return (
      <div key={i}>
        {m ? (
          <>
            <b>{m[1]}</b>
            <em>{m[2]}</em>
          </>
        ) : (
          <span className={l.trim().startsWith("#") ? "comment" : "val"}>
            {l || " "}
          </span>
        )}
      </div>
    );
  });
}
function App() {
  const [files, set] = S(sample),
    [env, envSet] = S(1),
    [f, file] = S(1),
    [id, select] = S("api"),
    [tab, T] = S(0),
    [panel, P] = S(0),
    [dark, D] = S(false),
    [mode, M] = S(0),
    [left, L] = S(true),
    [lib, B] = S(false),
    [query, Q] = S(""),
    [modal, show] = S(""),
    [toast, say] = S(""),
    [zoom, Z] = S(1),
    [pos, move] = S({}),
    [pan, shift] = S([0, 0]),
    [hand, H] = S(false),
    [w, W] = S(395),
    [lw, LW] = S(223),
    [size, resize] = S([600, 580]),
    [logs, log] = S(["已打开示例项目 shop-stack"]),
    [line, mark] = S(4),
    [scroll, sc] = S([0, 0]),
    [save, Saved] = S(() => {
      try {
        return JSON.parse(localStorage.getItem("studio-demo"));
      } catch {
        return null;
      }
    });
  const area = R(),
    editor = R(),
    past = R([]),
    future = R([]),
    last = R(model(sample, 1)),
    timer = R();
  let err, graph;
  try {
    graph = model(files, env);
    last.current = graph;
  } catch (e) {
    graph = last.current;
    err = { msg: e.msg || "当前结构暂不支持", f: e.f ?? f, line: e.line || 0 };
  }
  let { services: s } = graph,
    issues = err ? [err] : graph.issues,
    ids = Object.keys(s),
    pick = s[id],
    port = pick?.ports[0];
  function note(t) {
    say(t);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => say(""), 2300);
    log((a) => [t, ...a]);
  }
  function edit(a) {
    past.current.push(files);
    future.current = [];
    set(a);
  }
  function history(from, to) {
    if (!from.current.length) return;
    to.current.push(files);
    set(from.current.pop());
  }
  function jump(n, l = 0) {
    file(n);
    T(0);
    mark(l);
    sc([0, 0]);
    requestAnimationFrame(() => {
      if (editor.current) {
        editor.current.scrollTop = Math.max(0, (l - 4) * 24);
        editor.current.scrollLeft = 0;
      }
    });
  }
  function focus(k) {
    select(k);
    let v = s[k];
    if (!v || err) return;
    let n = v.refs[env] != null ? env : 0;
    if (tab === 0) jump(n, files[n].slice(0, v.refs[n]).split("\n").length - 2);
  }
  function change(p, h) {
    if (err || !p?.host) return;
    if (!/^\d+$/.test(h) || +h < 1 || +h > 65535)
      return note("请输入 1 至 65535 的整数");
    let v = files[p.f],
      t = v
        .slice(p.a, p.b)
        .replace(new RegExp('(^|:|["\\x27])' + p.host + ":"), "$1" + h + ":");
    edit(
      files.map((x, i) => (i === p.f ? v.slice(0, p.a) + t + v.slice(p.b) : x)),
    );
    note("已修改 " + p.id + " 的端口映射");
    mark(p.line);
  }
  function add(img) {
    if (err) return note("请先修复 YAML");
    let key = img.split(":")[0],
      k = key,
      i = 2;
    while (s[k]) k = key + "-" + i++;
    let doc = parseDocument(files[0]);
    if (!doc.get("services")?.items) return note("请在基础文件中定义 services");
    doc.setIn(["services", k], { image: img });
    edit([doc.toString(), ...files.slice(1)]);
    select(k);
    T(1);
    B(false);
    note("已添加 " + k);
  }
  function drag(e, fn) {
    e.preventDefault();
    let x = e.clientX,
      y = e.clientY;
    let run = (a) => fn(a.clientX - x, a.clientY - y);
    window.addEventListener("pointermove", run);
    window.addEventListener(
      "pointerup",
      () => window.removeEventListener("pointermove", run),
      { once: true },
    );
  }
  E(() => {
    if (!area.current) return;
    let r = new ResizeObserver(([x]) =>
      resize([x.contentRect.width, x.contentRect.height]),
    );
    r.observe(area.current);
    return () => r.disconnect();
  }, [mode]);
  function reset() {
    move({});
    Z(1);
    shift([0, 0]);
  }
  let anchors = {
      __proto__: null,
      web: [0, -165],
      api: [0, -5],
      postgres: [-130, 155],
      redis: [130, 155],
    },
    extra = 0;
  let xy = Object.fromEntries(
    ids.map((k) => [
      k,
      pos[k] ||
        anchors[k] || [
          extra % 2 ? 130 : -130,
          300 + Math.floor(extra++ / 2) * 135,
        ],
    ]),
  );
  let extraHeight = Math.ceil(extra / 2) * 135;
  let scale =
    Math.max(
      0.1,
      Math.min(
        1.17,
        (size[0] - 32) / 480,
        (size[1] - 65) / (445 + extraHeight),
      ),
    ) * zoom;
  let prod;
  try {
    prod = [model(files, 1), model(files, 2)];
  } catch {}
  E(() => {
    let close = (e) => {
      if (e.key === "Escape") show("");
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, []);
  const toolbar = (title, I, action, on) => (
    <Btn {...{ title, icon: I, action, on }} />
  );
  return (
    <main
      className={dark ? "dark" : ""}
      style={{ "--w": w + "px", "--lw": lw + "px" }}
    >
      <header>
        <strong>
          <i className="brand">
            <Layers />
          </i>
          Compose Studio
        </strong>
        <span className="slash">/</span>
        <Btn title="项目" action={() => show("项目管理")}>
          shop-stack
          <ChevronDown />
        </Btn>
        <Btn cls="env" title="切换环境" action={() => show("切换环境")}>
          <GitBranch />
          {env === 1 ? "开发环境" : "生产环境"}
          <ChevronDown />
        </Btn>
        <div className="grow" />
        {toolbar("撤销", Undo2, () => history(past, future))}
        {toolbar("重做", Redo2, () => history(future, past))}
        <u />
        <Btn
          title="比较环境"
          icon={GitCompareArrows}
          action={() => show("环境对比")}
        >
          对比
        </Btn>
        {toolbar("切换主题", dark ? Sun : Moon, () => D(!dark))}
        <u />
        <Btn title="保存到本机" icon={Save} action={() => show("保存本地副本")}>
          保存
        </Btn>
        <Btn
          cls="primary"
          title="导出"
          icon={Download}
          action={() => show("导出源文件")}
        >
          导出
        </Btn>
      </header>
      <div className="work">
        {left && (
          <aside>
            <div className="tabs">
              {["项目", "组件库"].map((t, i) => (
                <Btn
                  key={t}
                  title={t}
                  icon={i ? Boxes : FolderOpen}
                  on={+lib === i}
                  action={() => {
                    B(!!i);
                    Q("");
                  }}
                >
                  {t}
                </Btn>
              ))}
            </div>
            {lib ? (
              <>
                <label>
                  <Search />
                  <input
                    placeholder="搜索组件"
                    value={query}
                    onChange={(e) => Q(e.target.value)}
                  />
                </label>
                {catalog
                  .filter((v) => v.includes(query))
                  .map((v) => (
                    <button key={v} className="item" onClick={() => add(v)}>
                      <Logo img={v} size={18} />
                      {v.split(":")[0]}
                      <span className="grow" />
                      <Plus />
                    </button>
                  ))}
              </>
            ) : (
              <>
                <h4>
                  <ChevronDown />
                  配置文件
                  <span className="grow" />
                  {toolbar("导入配置", Upload, () => show("导入配置"))}
                </h4>
                {names.map((n, i) => (
                  <button
                    key={n}
                    className={"item " + (f === i ? "active" : "")}
                    onClick={() => {
                      jump(i);
                      if (mode === 1) M(0);
                    }}
                  >
                    <FileCode2 />
                    {n}
                  </button>
                ))}
                <hr />
                <h4>
                  <ChevronDown />
                  服务 <small>{ids.length}</small>
                  <span className="grow" />
                  {toolbar("添加服务", Plus, () => B(true))}
                </h4>
                {ids.map((k) => (
                  <button
                    key={k}
                    className={"item " + (id === k ? "active" : "")}
                    onClick={() => focus(k)}
                  >
                    <Logo img={s[k].image} size={17} />
                    {k}
                    <span className="grow" />
                    {issues.some((p) => p.id === k || p.other === k) && (
                      <CircleAlert className="red" />
                    )}
                  </button>
                ))}
                <hr />
                <h4>
                  <ChevronDown />
                  资源
                </h4>
                <button className="item" onClick={() => jump(0)}>
                  <Network />
                  default
                </button>
                {Object.values(s).some((v) => v.volumes) && (
                  <button className="item" onClick={() => jump(0, 14)}>
                    <HardDrive />
                    pgdata
                  </button>
                )}
              </>
            )}
          </aside>
        )}
        {left && (
          <div
            className="split"
            onPointerDown={(e) =>
              drag(e, (x) => LW(Math.min(320, Math.max(195, lw + x))))
            }
          />
        )}
        <div className="center">
          <div className="tools">
            {toolbar("项目栏", PanelLeft, () => L(!left))}
            <u />
            <b>工作台</b>
            <span className="grow" />
            <div className="group">
              {["画布", "分屏", "代码"].map((t, i) => (
                <Btn
                  key={t}
                  title={t}
                  icon={[Workflow, Columns2, Code2][i]}
                  on={mode === [1, 0, 2][i]}
                  action={() => M([1, 0, 2][i])}
                >
                  {t}
                </Btn>
              ))}
            </div>
            <span className="grow" />
            {toolbar("右侧面板", PanelRight, () => M(mode === 1 ? 0 : 1))}
          </div>
          <div className="middle">
            {mode !== 2 && (
              <section
                ref={area}
                className="canvas"
                onPointerDown={(e) =>
                  drag(e, (x, y) => shift([pan[0] + x, pan[1] + y]))
                }
                onWheel={(e) =>
                  Z((v) => Math.min(1.8, Math.max(0.45, v - e.deltaY * 0.001)))
                }
              >
                <div
                  className="plane"
                  style={{
                    transform:
                      "translate(" +
                      pan[0] +
                      "px," +
                      (pan[1] - (extraHeight * scale) / 2) +
                      "px) scale(" +
                      scale +
                      ")",
                  }}
                >
                  <svg className="wires">
                    <defs>
                      <marker
                        id="end"
                        markerWidth="6"
                        markerHeight="6"
                        refX="5"
                        refY="3"
                        orient="auto"
                      >
                        <path d="M0 0 L6 3 L0 6Z" fill="currentColor" />
                      </marker>
                    </defs>
                    {ids.flatMap((k) =>
                      s[k].deps
                        .filter((d) => Object.hasOwn(xy, d))
                        .map((d) => {
                          let [a, b] = xy[k],
                            [c, h] = xy[d];
                          b += 47;
                          h -= 52;
                          let m = (h + b) / 2;
                          return (
                            <path
                              key={k + d}
                              d={
                                "M" +
                                a +
                                " " +
                                b +
                                " C" +
                                a +
                                " " +
                                m +
                                " " +
                                c +
                                " " +
                                m +
                                " " +
                                c +
                                " " +
                                h
                              }
                              fill="none"
                              stroke="currentColor"
                              strokeWidth="1.8"
                              markerEnd="url(#end)"
                            />
                          );
                        }),
                    )}
                  </svg>
                  {ids.map((k) => {
                    let [x, y] = xy[k],
                      v = s[k],
                      p = v.ports[0];
                    return (
                      <article
                        key={k}
                        className={k === id ? "chosen" : ""}
                        style={{ left: x - 104, top: y - 47 }}
                        onPointerDown={(e) => {
                          if (hand) return;
                          e.stopPropagation();
                          focus(k);
                          drag(e, (dx, dy) =>
                            move({
                              ...pos,
                              [k]: [x + dx / scale, y + dy / scale],
                            }),
                          );
                        }}
                        onDoubleClick={() => {
                          select(k);
                          T(1);
                        }}
                      >
                        <div>
                          <Logo img={v.image} size={30} />
                          <div>
                            <b>{k}</b>
                            <code>{v.image || "build"}</code>
                          </div>
                          {issues.some((t) => t.id === k || t.other === k) && (
                            <CircleAlert className="red" />
                          )}
                        </div>
                        <footer>
                          <Network />
                          {p
                            ? (p.host ? p.host + " → " : "") + p.target
                            : "未发布端口"}
                          <span className="grow" />
                          {v.volumes && <Database />}
                        </footer>
                      </article>
                    );
                  })}
                </div>
                {err && (
                  <div className="warn">源文件异常 · 显示上次可用拓扑</div>
                )}
                <div
                  className="float"
                  onPointerDown={(e) => e.stopPropagation()}
                >
                  {toolbar("选择", MousePointer2, () => H(false), !hand)}
                  {toolbar("平移", Hand, () => H(true), hand)}
                  <u />
                  {toolbar("缩小", Minus, () => Z(Math.max(0.45, zoom - 0.1)))}
                  <button onClick={() => Z(1)}>
                    {Math.round(scale * 100)}%
                  </button>
                  {toolbar("放大", Plus, () => Z(Math.min(1.8, zoom + 0.1)))}
                  <u />
                  {toolbar("适应画布", Maximize, () => {
                    Z(1);
                    shift([0, 0]);
                  })}
                  {toolbar("恢复布局", LayoutGrid, reset)}
                </div>
              </section>
            )}
            {mode === 0 && (
              <div
                className="split"
                onPointerDown={(e) =>
                  drag(e, (x) => W(Math.max(310, Math.min(640, w - x))))
                }
              />
            )}
            {mode !== 1 && (
              <aside
                className="right"
                style={{ width: mode === 2 ? "100%" : "var(--w)" }}
              >
                <div className="tabs">
                  <Btn title="YAML" on={!tab} icon={Code2} action={() => T(0)}>
                    YAML
                  </Btn>
                  <Btn
                    title="属性"
                    on={tab === 1}
                    icon={SlidersHorizontal}
                    action={() => T(1)}
                  >
                    属性
                  </Btn>
                  <span className="grow" />
                  {toolbar("复制当前文件", Copy, async () => {
                    try {
                      await navigator.clipboard.writeText(files[f]);
                      note("已复制");
                    } catch {
                      note("请在编辑器中手动复制");
                    }
                  })}
                </div>
                {!tab ? (
                  <>
                    <div className="filename">
                      <FileCode2 />
                      {names[f]}
                      {files[f] !== sample[f] ? " •" : ""}
                    </div>
                    <div className="code">
                      <div className="numbers" style={{ top: -scroll[0] }}>
                        {files[f].split("\n").map((_, i) => (
                          <div
                            key={i}
                            className={
                              issues.some((p) => p.f === f && p.line === i)
                                ? "bad"
                                : ""
                            }
                          >
                            {i + 1}
                          </div>
                        ))}
                      </div>
                      <div className="text">
                        <pre
                          style={{
                            transform:
                              "translate(" +
                              -scroll[1] +
                              "px," +
                              -scroll[0] +
                              "px)",
                          }}
                        >
                          {highlight(files[f])}
                        </pre>
                        <div
                          className="cursor"
                          style={{ top: line * 24 - scroll[0] }}
                        />
                        <textarea
                          aria-label="YAML 源码"
                          ref={editor}
                          wrap="off"
                          spellCheck={false}
                          value={files[f]}
                          onScroll={(e) =>
                            sc([e.target.scrollTop, e.target.scrollLeft])
                          }
                          onSelect={(e) =>
                            mark(
                              e.target.value
                                .slice(0, e.target.selectionStart)
                                .split("\n").length - 1,
                            )
                          }
                          onChange={(e) =>
                            edit(
                              files.map((a, i) =>
                                i === f ? e.target.value : a,
                              ),
                            )
                          }
                        />
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="props">
                    {pick ? (
                      <>
                        <h3>
                          <Logo img={pick.image} />
                          {id}
                        </h3>
                        镜像<code>{pick.image}</code>依赖服务
                        <code>{pick.deps.join(", ") || "无"}</code>
                        {pick.ports.map((p) => (
                          <form
                            key={p.a + p.host}
                            onSubmit={(e) => {
                              e.preventDefault();
                              change(p, e.target.elements.port.value);
                            }}
                          >
                            宿主机端口 → 容器端口
                            <label>
                              <input name="port" defaultValue={p.host} />
                              <ArrowRight />
                              {p.target}
                            </label>
                            <button
                              className="primary"
                              disabled={!!err || !p.host}
                            >
                              应用修改
                            </button>
                          </form>
                        ))}
                        <button
                          onClick={() => {
                            jump(port?.f ?? 0, port?.line ?? 0);
                          }}
                        >
                          查看源文件 <ArrowUpRight />
                        </button>
                      </>
                    ) : (
                      "请选择服务"
                    )}
                  </div>
                )}
              </aside>
            )}
          </div>
          <div className="bottom">
            <div className="tabs">
              {["问题", "输出", "环境变量", "版本记录"].map((t, i) => (
                <Btn
                  key={t}
                  title={t}
                  on={panel === i}
                  action={() => P(panel === i ? -1 : i)}
                >
                  {t}
                  {!i && issues.length > 0 && (
                    <small className="count">{issues.length}</small>
                  )}
                </Btn>
              ))}
              <span className="grow" />
              {toolbar(
                "收起或展开",
                panel === -1 ? ChevronUp : ChevronDown,
                () => P(panel === -1 ? 0 : -1),
              )}
            </div>
            {panel !== -1 && (
              <div className="detail">
                {panel === 0 ? (
                  issues.length ? (
                    issues.map((p, i) => (
                      <div className="row" key={i}>
                        <button
                          onClick={() => {
                            if (p.id) select(p.id);
                            jump(p.f, p.line);
                            if (mode === 1) M(0);
                          }}
                        >
                          <CircleAlert className="red" />
                          {p.msg}
                          <code>
                            {names[p.f]}:{(p.line || 0) + 1}
                          </code>
                        </button>
                        <span className="grow" />
                        {p.other && (
                          <button
                            className="link"
                            onClick={() => {
                              select(p.id);
                              if (mode === 1) M(0);
                              T(1);
                            }}
                          >
                            修改端口
                            <ArrowRight />
                          </button>
                        )}
                      </div>
                    ))
                  ) : (
                    <div className="row">
                      <CheckCircle2 color="#16a36a" />
                      当前示例未发现端口冲突或缺失依赖
                    </div>
                  )
                ) : panel === 1 ? (
                  logs.map((l, i) => <div key={i}>{l}</div>)
                ) : panel === 2 ? (
                  Object.entries(pick?.environment || {}).map(([k, v]) => (
                    <div key={k}>
                      {id} · {k} = {String(v)}
                    </div>
                  ))
                ) : (
                  <button onClick={() => show("项目管理")}>
                    <History />
                    查看示例与本地副本
                  </button>
                )}
                {panel === 2 && !pick?.environment && "所选服务没有环境变量"}
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="status">
        <Box />
        本地示例 <u />
        {ids.length} 个服务 <span className="grow" />
        {issues.length ? "待检查" : "已检查"}
        <u />
        UTF-8 <u />
        YAML
      </div>
      {toast && <div className="toast">{toast}</div>}
      {modal && (
        <div
          className="mask"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) show("");
          }}
        >
          <div className="dialog">
            <h3>
              {modal}
              <span className="grow" />
              {toolbar("关闭", X, () => show(""))}
            </h3>
            {modal === "切换环境" ? (
              [1, 2].map((n) => (
                <button
                  key={n}
                  onClick={() => {
                    envSet(n);
                    jump(n);
                    P(0);
                    show("");
                  }}
                >
                  {env === n && <Check />}
                  {n === 1 ? "开发环境" : "生产环境"} · {names[n]}
                </button>
              ))
            ) : modal === "环境对比" ? (
              prod ? (
                <table>
                  <thead>
                    <tr>
                      <th>服务</th>
                      <th>开发 · 发布端口</th>
                      <th>生产 · 发布端口</th>
                    </tr>
                  </thead>
                  <tbody>
                    {[
                      ...new Set(prod.flatMap((g) => Object.keys(g.services))),
                    ].map((k) => (
                      <tr key={k}>
                        <td>{k}</td>
                        {prod.map((g, i) => (
                          <td key={i}>
                            {g.services[k]?.ports
                              .map((p) => p.host)
                              .join(", ") ||
                              (g.services[k] ? "未发布" : "无此服务")}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : (
                "请先修复 YAML"
              )
            ) : modal === "导出源文件" ? (
              names.map((n, i) => (
                <a
                  key={n}
                  download={n}
                  href={
                    "data:text/plain;charset=utf-8," +
                    encodeURIComponent(files[i])
                  }
                >
                  <Download />
                  {n}
                </a>
              ))
            ) : modal === "保存本地副本" ? (
              <>
                <p>
                  将三个示例文件保存在本浏览器，覆盖上次副本。请勿输入真实密钥。
                </p>
                <button
                  className="primary"
                  onClick={() => {
                    try {
                      localStorage.setItem(
                        "studio-demo",
                        JSON.stringify(files),
                      );
                      Saved(files);
                      note("已保存到本机");
                    } catch {
                      note("无法保存，请导出文件");
                    }
                    show("");
                  }}
                >
                  确认保存
                </button>
              </>
            ) : modal === "导入配置" ? (
              <>
                <p>
                  替换当前文件 {names[f]}，可撤销。仅使用短格式端口的演示配置。
                </p>
                <input
                  type="file"
                  accept=".yaml,.yml"
                  onChange={async (e) => {
                    let a = e.target.files[0];
                    if (a?.size > 1048576) return note("示例导入限制为 1 MiB");
                    if (a) {
                      let t = await a.text();
                      edit(files.map((x, i) => (i === f ? t : x)));
                      jump(f);
                      show("");
                    }
                  }}
                />
              </>
            ) : (
              <>
                {[sample, save].map((a, i) => (
                  <button
                    key={i}
                    disabled={!a}
                    onClick={() => {
                      edit(a);
                      jump(1);
                      envSet(1);
                      select("api");
                      reset();
                      show("");
                    }}
                  >
                    {i ? "恢复上次保存" : "重新载入示例"}
                  </button>
                ))}
              </>
            )}
          </div>
        </div>
      )}
    </main>
  );
}
createRoot(document.getElementById("root")).render(<App />);
