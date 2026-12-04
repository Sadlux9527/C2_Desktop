export function SettingRow({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="set-row">
      <div className="set-meta">
        <div className="set-t">{title}</div>
        {desc && <div className="set-d">{desc}</div>}
      </div>
      <div className="set-ctl">{children}</div>
    </div>
  );
}
