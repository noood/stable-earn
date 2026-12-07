"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ActionButton } from "@/app/components/ui";
import type { MetricMotion } from "@/app/components/value-motion";

type Curve = [number, number, number, number];
type Settings = { duration: number; curve: Curve; frequency: number };
export type MetricLabRun = { scope: string; from: number; to: number; motion: Omit<MetricMotion, "from"> };
type Props = { scope: string; total: string; disabled: boolean; children: (run?: MetricLabRun, suppressAutomaticMotion?: boolean) => ReactNode };

const defaults: Record<"wheel" | "count", Settings> = {
  wheel: { duration: 400, curve: [.1, .6, .4, .1], frequency: 30 },
  count: { duration: 480, curve: [.22, .65, .24, 1], frequency: 30 },
};
const curvePresets = [
  { label: "当前默认", curve: defaults.wheel.curve },
  { label: "起步略缓", curve: defaults.count.curve },
  { label: "柔和起止", curve: [.42, 0, .58, 1] as Curve },
  { label: "匀速", curve: [0, 0, 1, 1] as Curve },
];
const scenarios = [
  { label: "刷新增加", from: "823.45", to: "945.67" },
  { label: "刷新下降", from: "823.45", to: "712.08" },
  { label: "跨位进位", from: "999.99", to: "1000.00" },
  { label: "小数变化", from: "823.45", to: "823.46" },
  { label: "整数位不变", from: "945.67", to: "945.89" },
];
const curveText = (curve: Curve) => `cubic-bezier(${curve.join(", ")})`;

/** The production branch renders only the real metrics, with no simulator controls. */
export function MetricMotionLab(props: Props) {
  if (process.env.NODE_ENV !== "development") return props.children();
  return <LocalMetricMotionLab {...props} />;
}

function LocalMetricMotionLab({ scope, total, disabled, children }: Props) {
  const [enabled, setEnabled] = useState(false);
  const [expanded, setExpanded] = useState(true);
  const [advanced, setAdvanced] = useState(false);
  const [kind, setKind] = useState<"wheel" | "count">("wheel");
  const [settings, setSettings] = useState(defaults);
  const [from, setFrom] = useState(scenarios[0].from);
  const [to, setTo] = useState(scenarios[0].to);
  const [run, setRun] = useState<MetricLabRun>();
  const [reduced, setReduced] = useState(false);
  const sequence = useRef(0);
  const previewRef = useRef<HTMLDivElement>(null);
  const panelId = useId();
  const config = settings[kind];
  const preset = curvePresets.findIndex((item) => item.curve.every((value, i) => value === config.curve[i]));
  const scenario = scenarios.findIndex((item) => item.from === from && item.to === to);
  const scenarioValue = scenario >= 0 ? scenario : from === "0" && to === total.replace(/,/g, "") ? "opening" : "custom";
  const valid = from.trim() !== "" && to.trim() !== "" && Number.isFinite(Number(from)) && Number.isFinite(Number(to))
    && Number(from) >= 0 && Number(to) >= 0 && Number(from) <= 1e15 && Number(to) <= 1e15;

  useEffect(() => {
    const host = window.location.hostname;
    const allowed = host === "localhost" || host === "127.0.0.1" || host === "[::1]";
    const timer = window.setTimeout(() => setEnabled(allowed && new URLSearchParams(window.location.search).get("motionLab") === "1"), 0);
    const media = matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduced(media.matches);
    update();
    media.addEventListener("change", update);
    return () => { clearTimeout(timer); media.removeEventListener("change", update); };
  }, []);

  function updateSettings(patch: Partial<Settings>) {
    setSettings((previous) => ({ ...previous, [kind]: { ...previous[kind], ...patch } }));
  }
  function play(reverse = false) {
    if (!valid || disabled) return;
    const primaryMetric = previewRef.current?.querySelector<HTMLElement>(".metric-item-highlight");
    const box = primaryMetric?.getBoundingClientRect();
    if (box && (box.bottom > window.innerHeight || box.top < 0)) {
      // Reveal the result before starting, so a short preview cannot finish off screen.
      primaryMetric?.scrollIntoView({ block: "nearest", behavior: "instant" });
    }
    setRun({
      scope, from: Number(reverse ? to : from), to: Number(reverse ? from : to),
      motion: { id: --sequence.current, kind, duration: config.duration, easing: curveText(config.curve), updatesPerSecond: config.frequency },
    });
  }
  const activeRun = enabled && run?.scope === scope ? run : undefined;
  if (!enabled) return children();

  return <>
    <section className="metric-lab card mb-4" aria-label="数字动效模拟器">
      <div className="metric-lab-header">
        <button type="button" className="metric-lab-toggle" aria-expanded={expanded} aria-controls={panelId} onClick={() => setExpanded(!expanded)}>
          <span className="type-body font-semibold">数字动效模拟器</span><span className="metric-lab-chevron" aria-hidden="true">⌄</span>
        </button>
        <span className="type-caption text-muted">仅本地 · {activeRun ? "正在显示模拟金额" : "页面实际金额"}</span>
      </div>
      <div id={panelId} className="metric-lab-body" data-open={expanded} inert={!expanded}>
        <div><div className="metric-lab-content">
          <div className="metric-lab-grid">
            <label className="metric-lab-field"><span>数字效果</span><select className="settings-input" value={kind} onChange={(event) => setKind(event.target.value as typeof kind)}>
              <option value="wheel">Pulse 数字滚轮</option><option value="count">连续计数</option>
            </select></label>
            <label className="metric-lab-field"><span>总时长 <strong className="tabular-nums">{config.duration} ms</strong></span>
              <input type="range" min="200" max="1600" step="20" value={config.duration} onChange={(event) => updateSettings({ duration: Number(event.target.value) })} aria-label="总时长" />
            </label>
            <label className="metric-lab-field"><span>缓动节奏</span><select className="settings-input" value={preset < 0 ? "custom" : preset} onChange={(event) => {
              if (event.target.value !== "custom") updateSettings({ curve: [...curvePresets[Number(event.target.value)].curve] });
            }}>
              {curvePresets.map((item, index) => <option key={item.label} value={index}>{item.label}</option>)}<option value="custom" disabled>自定义曲线</option>
            </select></label>
            <label className="metric-lab-field"><span>金额场景</span><select className="settings-input" value={scenarioValue} onChange={(event) => {
              const selected = event.target.value;
              if (selected === "opening") { setFrom("0"); setTo(total.replace(/,/g, "")); }
              else if (selected !== "custom") { setFrom(scenarios[Number(selected)].from); setTo(scenarios[Number(selected)].to); }
            }}>
              {scenarios.map((item, index) => <option key={item.label} value={index}>{item.label}</option>)}
              <option value="opening">初次加载 · 从 0 开始</option><option value="custom" disabled>自定义金额</option>
            </select></label>
            <label className="metric-lab-field"><span>起始金额</span><input className="settings-input tabular-nums" type="number" min="0" max="1000000000000000" step="0.01" value={from} onChange={(event) => setFrom(event.target.value)} /></label>
            <label className="metric-lab-field"><span>目标金额</span><input className="settings-input tabular-nums" type="number" min="0" max="1000000000000000" step="0.01" value={to} onChange={(event) => setTo(event.target.value)} /></label>
          </div>
          <div className="metric-lab-tuning">
            {kind === "count" && <label className="metric-lab-field metric-lab-frequency"><span>换字频率 <strong>{config.frequency} 次／秒</strong></span><input type="range" min="10" max="60" step="5" value={config.frequency} onChange={(event) => updateSettings({ frequency: Number(event.target.value) })} aria-label="换字频率" /></label>}
            <div className="metric-lab-custom">
              <button type="button" className="metric-lab-toggle type-caption font-semibold" aria-expanded={advanced} aria-controls={`${panelId}-curve`} onClick={() => setAdvanced(!advanced)}>自定义缓动<span className="metric-lab-chevron" aria-hidden="true">⌄</span></button>
              <div id={`${panelId}-curve`} className="metric-lab-body" data-open={advanced} inert={!advanced}><div>
              <div className="metric-lab-curve" role="group" aria-label="缓动曲线参数">
              <svg viewBox="0 0 100 48" aria-label="缓动曲线预览" role="img"><path className="metric-lab-guide" d="M2 46 98 2" /><path d={`M2 46 C${2 + config.curve[0] * 96} ${46 - config.curve[1] * 44},${2 + config.curve[2] * 96} ${46 - config.curve[3] * 44},98 2`} /></svg>
              {config.curve.map((value, index) => <label key={`${kind}:${index}:${value}`} className="metric-lab-field"><span>{["X1", "Y1", "X2", "Y2"][index]}</span><input className="settings-input tabular-nums" type="number" min="0" max="1" step="0.01" defaultValue={value} onBlur={(event) => {
                const next = Number(event.target.value);
                if (event.target.value === "" || !Number.isFinite(next) || next < 0 || next > 1) { event.target.value = String(value); return; }
                const curve: Curve = [...config.curve]; curve[index] = next; updateSettings({ curve });
              }} /></label>)}
              </div>
              </div></div>
            </div>
          </div>
          <div className="metric-lab-footer">
            <div className="metric-lab-actions">
              <ActionButton disabled={disabled || !valid} onClick={() => play()}>播放</ActionButton>
              <ActionButton variant="secondary" disabled={disabled || !valid} onClick={() => play(true)}>反向播放</ActionButton>
              <ActionButton variant="text" onClick={() => setRun(undefined)}>还原页面</ActionButton>
              <ActionButton variant="text-inline" aria-label="恢复默认参数" onClick={() => { setSettings(defaults); setRun(undefined); }}>恢复默认</ActionButton>
            </div>
            <p className="type-caption text-muted">{reduced ? "系统已开启减少动态效果，预览将直接显示结果。" : !valid ? "请填写 0–1,000,000,000,000,000 之间的金额。" : "金额用于总持仓，其余指标从 0 重播。"}</p>
          </div>
        </div></div>
      </div>
    </section>
    <div ref={previewRef} className="metric-lab-preview">{children(activeRun, true)}</div>
  </>;
}
