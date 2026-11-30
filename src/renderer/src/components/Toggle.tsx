// The on/off switch (SYSTEM-DESIGN.md §10: every independent on/off setting is one). A
// checkbox under a painted track, so the keyboard and screen readers get the real control;
// the styles are `.toggle-switch` in shared.css.

export default function Toggle({
  checked,
  disabled,
  label,
  onChange
}: {
  checked: boolean
  disabled?: boolean
  /** Its accessible name: the row's label. */
  label: string
  onChange: (on: boolean) => void
}) {
  return (
    <label className="toggle-switch">
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} aria-label={label} />
      <span className="toggle-track">
        <span className="toggle-thumb" />
      </span>
    </label>
  )
}
