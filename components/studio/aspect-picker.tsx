"use client";

/** The shape of the result, drawn at its true proportions. */
export function AspectPicker({ options, value, onChange, labels }: {
  options: readonly string[]; value: string; onChange: (v: string) => void; labels?: Record<string, string>;
}) {
  return (
    <div role="radiogroup" aria-label="Format" className="tf-aspects">
      {options.map((option) => {
        const [w, h] = option.split(":").map(Number);
        const scale = 22 / Math.max(w, h);
        return (
          <button key={option} type="button" role="radio" aria-checked={option === value} aria-label={`${option}, ${labels?.[option] ?? ""}`} title={labels?.[option]} className="tf-aspect" onClick={() => onChange(option)}>
            <span className="tf-aspect__box"><span style={{ width: w * scale, height: h * scale }} /></span>{option}
          </button>
        );
      })}
    </div>
  );
}
