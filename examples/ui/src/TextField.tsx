import './text-field.css'

export type TextFieldProps = {
  /** Says what to type, above the field. */
  label?: string
  placeholder?: string
  /** The name the form sends the value under. */
  name?: string
  value?: string
  onChange?: (value: string) => void
}

/** A one-line field with its label. */
export function TextField({ label, placeholder, name, value, onChange }: TextFieldProps) {
  return (
    <label className="ui-text-field">
      {label && <span className="ui-text-field__label">{label}</span>}
      <input className="ui-text-field__input" name={name} value={value} placeholder={placeholder} onChange={onChange && ((event) => onChange(event.target.value))} />
    </label>
  )
}
